/**
 * MediaPipe 手势识别。
 *
 * 设计前提：这一整块都是「锦上添花」。没有摄像头、用户拒绝授权、CDN 连不上，
 * 都只会让手势失效，绝不能影响 3D 场景的渲染 —— 旧版本把 `await initMediaPipe()`
 * 放在 init() 里且没有兜底，模型下载一失败就永远停在 loading 界面。
 */
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { CONFIG, STATE } from './config.js?v=202612102107';
import { particleSystem } from './particle.js?v=202612102107';
import { setStatus, setDebug } from './ui.js?v=202612102107';

const WASM_PATH = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm';
// 构建号，由 tools/build_site.py 写进 <meta name="build">，用来确认浏览器拿到的不是旧 JS
const BUILD = (typeof document !== 'undefined' && document.querySelector('meta[name="build"]')?.content) || 'dev';

const MODEL_PATH =
    'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const MODE_LABEL = {
    TREE: '握拳 · 聚成树',
    SCATTER: '张开 · 星云',
    FOCUS: '捏合 · 看照片',
    CAKE: '比心 · 生日蛋糕',
};

/** 比心要连续保持多久才算数（毫秒）。太短会被路过的姿势误触，太长又显得迟钝。 */
const HEART_HOLD_MS = 260;      // 进入蛋糕需要连续「比心」这么久
const HEART_RELEASE_MS = 300;   // 连续这么久不像比心才允许离开蛋糕
const SCATTER_HOLD_MS = 650;    // 张开手要停这么久才炸开，避免挥手误触

let heartSince = 0;
let heartLostSince = 0;
let scatterSince = 0;
let cakeGraceUntil = 0;


// 连续出错多少帧才提示用户（偶发单帧失败不值得打扰）
const ERROR_LIMIT = 30;

let handLandmarker = null;
let video = null;
let lastVideoTime = -1;
let consecutiveErrors = 0;

/** @returns {Promise<boolean>} 手势是否成功启用 */
export async function initGestures() {
    video = document.getElementById('webcam');

    try {
        const vision = await FilesetResolver.forVisionTasks(WASM_PATH);
        handLandmarker = await HandLandmarker.createFromOptions(vision, {
            baseOptions: { modelAssetPath: MODEL_PATH, delegate: 'GPU' },
            runningMode: 'VIDEO',
            numHands: 1,
        });
    } catch (err) {
        console.warn('[tree] 手势模型加载失败，仅鼠标模式可用', err);
        disableWebcamUI('手势模型加载失败 · 鼠标仍可操作');
        return false;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
        disableWebcamUI('此浏览器不支持摄像头 · 鼠标仍可操作');
        return false;
    }

    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
        });
        video.srcObject = stream;
        video.muted = true;
        // iOS Safari 少这两个属性就会把视频抬成全屏接管，预览框里一片黑
        video.setAttribute('playsinline', '');
        video.setAttribute('webkit-playsinline', '');

        // iPhone 上常见的坑：流拿到了，但 video 停在「暂停」状态 ——
        // 预览黑屏、手势也永远触发不了。显式 play()，并在随后几秒反复重试。
        const tryPlay = () => {
            const p = video.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
        };
        tryPlay();

        let retries = 0;
        const retryTimer = setInterval(() => {
            if (!video.paused && video.readyState >= 2) {
                clearInterval(retryTimer);
                return;
            }
            tryPlay();
            if (++retries > 12) clearInterval(retryTimer);
        }, 500);

        // 兜底：首次触摸页面时再唤醒一次（iOS 只允许在用户手势里播放）
        const wakeOnTouch = () => {
            tryPlay();
            document.removeEventListener('pointerdown', wakeOnTouch);
        };
        document.addEventListener('pointerdown', wakeOnTouch);

        let started = false;
        const startLoop = () => {
            if (started) return;
            started = true;
            predictWebcam();
        };
        if (video.readyState >= 2) startLoop();
        video.addEventListener('loadeddata', startLoop, { once: true });
        setTimeout(() => {
            if (video.paused) tryPlay();
            startLoop();
        }, 2000);

        setStatus('摄像头已开启，伸手试试');
        return true;
    } catch (err) {
        console.warn('[tree] 摄像头不可用', err);
        disableWebcamUI('摄像头不可用 · 鼠标仍可操作');
        return false;
    }
}

function disableWebcamUI(message) {
    const wrapper = document.getElementById('webcam-wrapper');
    if (wrapper) wrapper.style.display = 'none';
    setStatus(message);
}

function predictWebcam() {
    // rAF 必须排在最前：一旦 detectForVideo 抛错（video 尚未就绪、GPU 上下文
    // 丢失、ROI 异常），循环就再也排不上队，手势会在余下的整个会话里静默失效。
    requestAnimationFrame(predictWebcam);

    if (!handLandmarker || video.currentTime === lastVideoTime) return;
    lastVideoTime = video.currentTime;

    try {
        processGestures(handLandmarker.detectForVideo(video, performance.now()));
    } catch (err) {
        // 偶发一帧失败无所谓，下一帧再来；连续失败才值得提醒
        if (++consecutiveErrors === ERROR_LIMIT) {
            console.warn(`[tree] 手势识别连续 ${ERROR_LIMIT} 帧出错，已降级为鼠标操作`, err);
            setStatus('手势识别异常 · 鼠标仍可操作');
        }
        return;
    }

    consecutiveErrors = 0;
}

/**
 * 单手「比心」（指心）：拇指尖和食指尖靠拢成一个小圈，其余三指蜷起。
 *
 * 它和「捏合」的前半段几乎一样，只能靠后三指是否蜷起来区分 ——
 * 因此这个判定必须排在捏合前面。所有阈值都用相对比例，
 * 免得手离镜头远近不同就失效。
 *
 * @param {Array<{x:number,y:number,z:number}>} lm 21 个手部关键点
 * @param {number} handSize 手腕→中指指根的距离
 * @param {number} pinchRatio 拇指尖到食指尖的距离 / handSize
 */
export function heartMetrics(lm, handSize) {
    const dist = (a, b) => Math.hypot(lm[a].x - lm[b].x, lm[a].y - lm[b].y);

    // 「这根手指是不是伸直的」用「指尖到掌指关节」和「第二关节到掌指关节」的比值。
    // 伸直时指尖比第二关节离掌指关节更远；蜷起来时指尖折回掌心，反而更近。
    // 之前的写法是跟「手腕」比距离，比心时整只手掌往前倾，弯曲的 Ring/Pinky 指尖
    // 仍然比掌指关节离手腕远，被误判成伸直（实测 ring Y · pinky Y），把比心本身排除了。
    // 换成以掌指关节为原点后，只反映手指自身的折叠程度，跟手怎么摆、离镜头多远无关。
    const ext = (mcp, pip, tip) => dist(tip, mcp) > dist(pip, mcp) * 1.15;

    const curledCount = [12, 16, 20].filter((tip) => !ext(tip - 3, tip - 2, tip)).length;

    return {
        // 拇指尖到食指尖的距离（已按手的大小归一化）：贴在一起时接近 0
        d48: dist(4, 8) / handSize,
        curledCount,
        // 食指尖离手腕有多远：握拳时指尖缩回掌心，比心时食指还支在外面
        indexOut: dist(8, 0) / handSize,
        // 拇指是否支出去：握拳时拇指横压在手指上，指尖(4) 反而离小指根(17) 更近。
        // 这是区分「比心」和「握拳」最稳的一条，而且和手大手小无关。
        thumbOut: dist(4, 17) > dist(2, 17) * 1.02,
        indexExt: ext(5, 6, 8),
        middleExt: ext(9, 10, 12),
        ringExt: ext(13, 14, 16),
        pinkyExt: ext(17, 18, 20),
    };
}

/**
 * 单手「比心」（指心）：拇指尖和食指尖贴在一起，其余三指蜷起。
 *
 * 难点是它和「握拳」几乎重叠 —— 都是手指蜷起来。分开它们靠两点：
 * 1. 比心时两颗指尖是真的贴住（d48 ≈ 0.05–0.2），握拳时拇指横压在指背上，通常 > 0.3；
 * 2. 比心时食指虽然回勾，但指尖仍支在手掌外面（indexOut 大），握拳时指尖收进掌心。
 */
export function isFingerHeart(lm, handSize, pinchRatio, extensionRatio) {
    if (!lm || lm.length < 21) return false;
    if (handSize <= 0.02) return false;

    const m = heartMetrics(lm, handSize);

    // 几何判据（参考开源实现 hand-gesture-recognition 的 FingerHeart 规则，改成相对量）：
    //   1. 拇指尖和食指尖贴住          → pinchRatio < 0.55
    //   2. 拇指是支出来的（排除握拳）  → thumbOut
    //   3. 中指+无名指没有同时伸直（排除 OK / 张开手）
    // 不要求「后三指全蜷」：很多人比心时中指是半弯的，硬要 curl >= 3 会一直不触发。
    // 排除的只是「整只手摊开的捏合」：中/无/小指同时伸直说明是 OK 或捏合看照片。
    // 不能只要求「中指和无名指不同时伸」——很多人的比心中指是半伸的（实测 mid Y），
    // 那样会把真正的比心也挡掉。
    return pinchRatio < 0.6
        && m.thumbOut
        && !(m.middleExt && m.ringExt && m.pinkyExt)
        && (m.indexExt || extensionRatio > 1.05);
}


/**
 * 「像比心」的宽松判定：只用来**保持**蛋糕状态，不用来判断进入。
 *
 * 用户实测发现，真正的比心在连续几帧里 curl 会从 3 掉到 2、ext 会从 1.45 掉到 1.33，
 * 用严格条件会让状态一帧一变，表现就是「比心之后乱跳」。
 * 所以进入用严格条件（isFingerHeart），维持用这条更松的线 + 时间滞回。
 */
export function isHeartLike(lm, handSize, pinchRatio, extensionRatio) {
    if (!lm || lm.length < 21) return false;
    if (handSize <= 0.02) return false;

    const m = heartMetrics(lm, handSize);
    // 放宽版：指尖贴得更松、拇指要求仍在，但不卡中指/无名指的伸直
    return m.thumbOut && pinchRatio < 0.9
        && !(m.middleExt && m.ringExt && m.pinkyExt)
        && extensionRatio > 0.9;
}

/**
 * 用「相对比例」而非绝对像素距离判定手势，
 * 这样手离摄像头远近不同也能稳定识别。
 */
function pickFocusTarget() {
    const photos = particleSystem.filter((p) => p.type === 'PHOTO');
    return photos.length ? photos[Math.floor(Math.random() * photos.length)].mesh : null;
}

export function processGestures(result) {
    if (!result.landmarks?.length) {
        STATE.hand.detected = false;
        heartSince = 0;
        heartLostSince = 0;
        scatterSince = 0;
        cakeGraceUntil = 0;
        // 手离开了，就别让蛋糕孤零零停在屏幕中间
        if (STATE.mode === 'FOCUS' && STATE.locked) {
            // 锁定时手离开画面：回到锁定的形态，而不是把照片留在眼前
            STATE.mode = STATE.lockedMode || 'TREE';
            STATE.focusTarget = null;
        } else if (STATE.mode === 'CAKE') {
            STATE.mode = STATE.locked ? (STATE.lockedMode || 'TREE') : 'TREE';
            STATE.focusTarget = null;
        }
        setStatus('未检测到手');
        setDebug('—');
        return;
    }

    const lm = result.landmarks[0];
    const wrist = lm[0];
    const middleMCP = lm[9];   // 中指指根

    // 以「手腕→中指指根」为基准长度，抵消远近带来的尺度差异。
    // 这道门槛必须在写 STATE.hand 之前：手太小说明人离得很远或识别不稳，
    // 此时的坐标抖得厉害，一旦写进去就会直接甩动 SCATTER 模式下的视角。
    const handSize = Math.hypot(middleMCP.x - wrist.x, middleMCP.y - wrist.y);
    if (handSize < CONFIG.gestures.minHandSize) {
        STATE.hand.detected = false;
        return;
    }

    STATE.hand.detected = true;

    // 取负号做镜像：预览画面用 CSS scaleX(-1) 翻转过（照镜子的直觉），
    // 而 MediaPipe 给的是未翻转的原始坐标。不翻的话，用户看着预览里手往右移，
    // 树却往反方向转 —— 画面和操作对不上。
    STATE.hand.x = -(middleMCP.x - 0.5) * 2;
    STATE.hand.y = (middleMCP.y - 0.5) * 2;

    const tips = [lm[8], lm[12], lm[16], lm[20]];
    const avgTipDist =
        tips.reduce((sum, t) => sum + Math.hypot(t.x - wrist.x, t.y - wrist.y), 0) / tips.length;

    const extensionRatio = avgTipDist / handSize;
    const pinchRatio = Math.hypot(lm[4].x - lm[8].x, lm[4].y - lm[8].y) / handSize;

    const now = performance.now();
    const strictHeart = isFingerHeart(lm, handSize, pinchRatio, extensionRatio);
    const heartLike = isHeartLike(lm, handSize, pinchRatio, extensionRatio);
    const metrics = heartMetrics(lm, handSize);

    setDebug(
        `size ${handSize.toFixed(3)} · ext ${extensionRatio.toFixed(2)} · d48 ${metrics.d48.toFixed(2)} · ` +
        `curl ${metrics.curledCount} · out ${metrics.indexOut.toFixed(2)} · ` +
        `thumb ${metrics.thumbOut ? 'Y' : 'n'} · mid ${metrics.middleExt ? 'Y' : 'n'} · ` +
        `ring ${metrics.ringExt ? 'Y' : 'n'} · pinky ${metrics.pinkyExt ? 'Y' : 'n'} · ` +
        `heart ${strictHeart ? 'Y' : heartLike ? '~' : 'n'} · v${BUILD}`
    );

    const g = CONFIG.gestures;
    const openHand = metrics.curledCount <= 1 && extensionRatio > g.openExtensionRatio;

    // 捏合必须「手指是伸开的」：握拳时拇指横压在食指上，d48 一样很小（实测 0.09），
    // 只看拇指食指间距会把握拳误判成捏合。
    const pinching = pinchRatio < g.pinchRatio && extensionRatio > 1.25;

    // ---- 计时器：进入靠严格条件，离开靠「连续多久不像」 ----
    if (strictHeart) {
        if (!heartSince) heartSince = now;
    } else {
        heartSince = 0;
    }

    if (heartLike) {
        heartLostSince = 0;
    } else if (!heartLostSince) {
        heartLostSince = now;
    }

    if (openHand) {
        if (!scatterSince) scatterSince = now;
    } else {
        scatterSince = 0;
    }

    const heartHeld = heartSince > 0 && now - heartSince >= HEART_HOLD_MS;
    const heartReleased = heartLostSince > 0 && now - heartLostSince >= HEART_RELEASE_MS;
    const openHeld = scatterSince > 0 && now - scatterSince >= SCATTER_HOLD_MS;

    // ---- 目标形态 ----
    let desired = STATE.mode;

    if (STATE.mode === 'CAKE') {
        // 已经在蛋糕里：只要没有「连续 300ms 都不像比心」就钉死在这儿。
        // 注意这里不能再受 cakeGraceUntil 约束，否则刚进去就被自己踢出来。
        if (!heartReleased) {
            desired = 'CAKE';
        } else if (openHeld) {
            desired = 'SCATTER';
        } else {
            desired = 'TREE'; // 松手的中间态也回树，不回星云
        }
    } else if (heartHeld) {
        desired = 'CAKE';
    } else if (extensionRatio < g.fistExtensionRatio) {
        desired = 'TREE';
    } else if (pinching) {
        desired = 'FOCUS';
    } else if (openHeld) {
        desired = 'SCATTER';
    } else {
        desired = STATE.mode === 'FOCUS' ? (openHand ? 'SCATTER' : STATE.mode) : STATE.mode;
    }

    // 锁定形态：除了捏合看照片，别的手势一律不生效
    if (STATE.locked) {
        const base = STATE.lockedMode || 'TREE';
        if (pinching) {
            desired = 'FOCUS';
        } else if (STATE.mode === 'FOCUS') {
            desired = base;
        } else {
            desired = base;
        }
    }

    if (desired !== STATE.mode) {
        // 进蛋糕给一段保护期：刚变完蛋糕，任何手势都别立刻把它顶掉
        if (desired === 'CAKE') cakeGraceUntil = now + 900;

        STATE.mode = desired;
        STATE.focusTarget = desired === 'FOCUS' ? pickFocusTarget() : null;
    }

    setStatus(MODE_LABEL[STATE.mode] ?? STATE.mode);
}

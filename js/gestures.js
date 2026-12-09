/**
 * MediaPipe 手势识别。
 *
 * 设计前提：这一整块都是「锦上添花」。没有摄像头、用户拒绝授权、CDN 连不上，
 * 都只会让手势失效，绝不能影响 3D 场景的渲染 —— 旧版本把 `await initMediaPipe()`
 * 放在 init() 里且没有兜底，模型下载一失败就永远停在 loading 界面。
 */
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { CONFIG, STATE } from './config.js';
import { particleSystem } from './particle.js';
import { setStatus, setDebug } from './ui.js';

const WASM_PATH = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm';
const MODEL_PATH =
    'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const MODE_LABEL = {
    TREE: '握拳 · 聚成树',
    SCATTER: '张开 · 星云',
    FOCUS: '捏合 · 看照片',
    CAKE: '比心 · 生日蛋糕',
};

/** 比心要连续保持多久才算数（毫秒）。太短会被路过的姿势误触，太长又显得迟钝。 */
const HEART_HOLD_MS = 320;

let heartSince = 0;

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

    // 三根手指里蜷起了几根：蜷起时指尖比第二关节更靠近手腕
    const curledCount = [12, 16, 20].filter((tip) => dist(tip, 0) < dist(tip - 2, 0)).length;

    return {
        // 拇指尖到食指尖的距离（已按手的大小归一化）：贴在一起时接近 0
        d48: dist(4, 8) / handSize,
        curledCount,
        // 食指尖离手腕有多远：握拳时指尖缩回掌心，比心时食指还支在外面
        indexOut: dist(8, 0) / handSize,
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

    const { curledCount } = heartMetrics(lm, handSize);

    // 实测（用户真手，两次采样）：
    //   握拳 → ext 0.93 · d48 0.09 · curl 3
    //   比心 → ext 1.39~2.69 · d48 0.34~1.08 · curl 3   ← d48 抖得很厉害，不能作为主判据
    //   张开 → ext 1.83 · d48 0.96 · curl 0
    // 结论：curl（中指/无名指/小指全蜷）先排除张开手，ext 再排除握拳。
    // d48 只留一个宽松上限，防止「指人」那种伸食指的姿势被误判。
    return curledCount >= 3 && extensionRatio > 1.45 && pinchRatio < 1.25;
}

/**
 * 用「相对比例」而非绝对像素距离判定手势，
 * 这样手离摄像头远近不同也能稳定识别。
 */
export function processGestures(result) {
    if (!result.landmarks?.length) {
        STATE.hand.detected = false;
        heartSince = 0;
        // 手离开了，就别让蛋糕孤零零停在屏幕中间
        if (STATE.mode === 'CAKE') {
            STATE.mode = 'TREE';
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

    const heart = isFingerHeart(lm, handSize, pinchRatio, extensionRatio);
    const now = performance.now();
    if (heart) {
        if (!heartSince) heartSince = now;
    } else {
        heartSince = 0;
    }
    const heartHeld = heart && now - heartSince >= HEART_HOLD_MS;

    const metrics = heartMetrics(lm, handSize);
    setDebug(
        `size ${handSize.toFixed(3)} · ext ${extensionRatio.toFixed(2)} · d48 ${metrics.d48.toFixed(2)} · ` +
        `curl ${metrics.curledCount} · out ${metrics.indexOut.toFixed(2)} · heart ${heart ? 'Y' : 'n'}`
    );

    const g = CONFIG.gestures;

    // 比心必须最先判：它的前三指姿势和握拳、后两指和捏合都重合
    if (heartHeld) {
        STATE.mode = 'CAKE';
        STATE.focusTarget = null;
    } else if (extensionRatio < g.fistExtensionRatio) {
        STATE.mode = 'TREE';
        STATE.focusTarget = null;
    } else if (pinchRatio < g.pinchRatio) {
        if (STATE.mode !== 'FOCUS') {
            STATE.mode = 'FOCUS';
            const photos = particleSystem.filter((p) => p.type === 'PHOTO');
            STATE.focusTarget = photos.length
                ? photos[Math.floor(Math.random() * photos.length)].mesh
                : null;
        }
    } else if (extensionRatio > g.openExtensionRatio) {
        STATE.mode = 'SCATTER';
        STATE.focusTarget = null;
    } else if (STATE.mode === 'CAKE') {
        // 比心松手的瞬间往往既不是拳也不是掌，这里显式退回圣诞树
        STATE.mode = 'TREE';
        STATE.focusTarget = null;
    }

    setStatus(MODE_LABEL[STATE.mode] ?? STATE.mode);
}

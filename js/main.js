/**
 * 入口：按顺序搭好场景，先跑起渲染循环，再去后台加载手势模型。
 */
import { CONFIG, STATE, applyQuality } from './config.js?v=202612102107';
import { initScene, composer, controls, mainGroup, clock } from './scene.js?v=202612102107';
import { createTree, createDust, updateStar, updateGarlands, updateCelebration } from './tree.js?v=202612102107';
import { createSnow, updateSnow } from './snow.js?v=202612102107';
import { initPhotos, loadInitialPhotos, handleImageUpload, loadPlaceholderPhotos, photoCount } from './photos.js?v=202612102107';
import { readSecureManifest, showUnlockGate } from './secure.js?v=202612102107';
import { updateParticles } from './particle.js?v=202612102107';
import { initGestures, processGestures, heartMetrics, isFingerHeart } from './gestures.js?v=202612102107';
import { initUI, hideLoader, setStatus } from './ui.js?v=202612102107';
import { initDemo, isDemoMode, updateDemo } from './demo.js?v=202612102107';
import { initBackgroundMusic } from './audio.js?v=202612102107';
import { initFireworks, updateFireworks } from './fireworks.js?v=202612102107';
import { particleSystem } from './particle.js?v=202612102107';

function boot() {
    const tier = applyQuality();
    console.info(
        `[tree] 画质档位：${tier}（装饰物 ${CONFIG.particles.count} / 金尘 ${CONFIG.particles.dustCount} / 雪花 ${CONFIG.particles.snowCount}）` +
        ' · 可用 ?quality=high|medium|low 强制指定'
    );

    // 要在 initUI 之前确定，否则首次引导会盖在演示画面上
    initDemo(pickRandomPhoto);

    initScene();
    createTree();
    createDust();
    createSnow();
    initFireworks();
    initPhotos();
    initUI();
    initBackgroundMusic();

    // 关键：先让画面动起来再做别的。
    // 旧版本要 await 完 MediaPipe 才调 animate()，模型下载失败就是一片永久黑屏。
    animate();
    hideLoader();

    // 加密照片要等用户输口令，所以这里不直接 loadInitialPhotos
    startPhotoLoading();

    // 方便自动化检查当前挂了几张照片
    window.__treeDebug = {
        photoCount,
        // 调试用：没有摄像头时也能直接看蛋糕形态
        setMode: (mode) => {
            STATE.mode = mode;
            STATE.focusTarget = null;
        },
        getMode: () => STATE.mode,
        // 调试用：喂一组 21 点手部关键点，验证手势状态机（不需要摄像头）
        feedGesture: (landmarks) => processGestures({ landmarks: landmarks ? [landmarks] : [] }),
        // 调试用：直接算某个手型的几何指标，确认扩展判据（不需要摄像头）
        heartDebug: (landmarks) => {
            const size = Math.hypot(landmarks[0].x - landmarks[9].x, landmarks[0].y - landmarks[9].y);
            const m = heartMetrics(landmarks, size);
            const ext = (m.indexOut + m.d48) / 2;
            return { ...m, size, heart: isFingerHeart(landmarks, size, m.d48, ext) };
        },
        // 调试用：直接聚焦第 N 张照片，验证照片是否真的停在画面正中
        focusPhoto: (index = 0) => {
            const photos = particleSystem.filter((p) => p.type === 'PHOTO');
            if (!photos.length) return false;
            STATE.focusTarget = photos[Math.abs(index) % photos.length].mesh;
            STATE.mode = 'FOCUS';
            return true;
        },
    };

    if (isDemoMode()) return;

    setStatus('正在加载手势模型…');
    initGestures().then((ok) => {
        if (ok) return;
        console.info('[tree] 手势不可用，可用鼠标拖拽旋转、滚轮缩放，T / S 切换形态');
    });
}

/**
 * 有加密清单就走密码框，没有就按老规矩读明文 manifest。
 * 解密出来的照片和用户手选的一样，都走 handleImageUpload，省得两套逻辑。
 */
async function startPhotoLoading() {
    const secure = await readSecureManifest();

    if (!secure) {
        loadInitialPhotos();
        return;
    }

    showUnlockGate(secure, {
        onUnlocked: (files) => {
            handleImageUpload({ target: { files, value: '' } });
        },
        onSkip: () => {
            loadPlaceholderPhotos();
            addUnlockAgain(secure);
        },
    });
}

/**
 * 「先随便看看」之后树上是占位图。留一个小按钮，随时可以把口令输回来。
 */
function addUnlockAgain(manifest) {
    if (document.getElementById('unlock-again')) return;

    const btn = document.createElement('button');
    btn.id = 'unlock-again';
    btn.type = 'button';
    btn.textContent = '🔒 输入口令加载照片';
    btn.addEventListener('click', () => {
        btn.remove();
        showUnlockGate(manifest, {
            onUnlocked: (files) => handleImageUpload({ target: { files, value: '' } }),
            onSkip: () => addUnlockAgain(manifest),
        });
    });
    document.body.appendChild(btn);
}

/** 随机挑一张照片作为 FOCUS 目标。 */
function pickRandomPhoto() {
    const photos = particleSystem.filter((p) => p.type === 'PHOTO');
    return photos.length ? photos[Math.floor(Math.random() * photos.length)].mesh : null;
}

function animate() {
    requestAnimationFrame(animate);

    const dt = Math.min(clock.getDelta(), 0.1); // 切回标签页时 dt 会很大，钳一下防止粒子瞬移

    updateDemo(dt, pickRandomPhoto);
    updateRotation(dt);
    updateCelebration(dt);

    // 必须在 updateParticles 之前刷新：FOCUS 模式要把世界坐标换算回 mainGroup
    // 的局部坐标，而 matrixWorld 默认要等到 render() 才更新 —— 那样用的就是上一帧
    // 的朝向，被选中的照片在树旋转时会跟着飘而不是钉在镜头前。
    mainGroup.updateMatrixWorld(true);

    updateParticles(dt, STATE.mode, STATE.focusTarget);
    updateSnow(dt);
    updateStar(dt);
    updateGarlands(clock.elapsedTime, dt);
    updateFireworks(dt);

    controls.update();
    composer.render();
}

/** 手势散开时由手的位置驱动旋转，否则缓慢自转。 */
function updateRotation(dt) {
    if (STATE.mode === 'SCATTER' && STATE.hand.detected) {
        const targetY = STATE.hand.x * Math.PI * 0.9;
        const targetX = STATE.hand.y * Math.PI * 0.25;
        STATE.rotation.y += (targetY - STATE.rotation.y) * 3.0 * dt;
        STATE.rotation.x += (targetX - STATE.rotation.x) * 3.0 * dt;
    } else if (!STATE.userControllingCamera) {
        const spin = STATE.mode === 'TREE' ? 0.3 : 0.1;
        STATE.rotation.y += spin * dt;
        if (STATE.mode === 'TREE') {
            STATE.rotation.x += (0 - STATE.rotation.x) * 2.0 * dt;
        }
    }

    mainGroup.rotation.y = STATE.rotation.y;
    mainGroup.rotation.x = STATE.rotation.x;
}

boot();

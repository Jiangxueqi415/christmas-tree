/**
 * 界面：加载遮罩、上传按钮、首次引导、保存图片、快捷键、状态条。
 */
import { STATE, CONFIG } from './config.js?v=202612102047';
import { handleImageUpload } from './photos.js?v=202612102047';
import { saveImage } from './capture.js?v=202612102047';
import { isDemoMode } from './demo.js?v=202612102047';

const SEEN_KEY = 'grand-luxury-tree:onboarded';

let statusEl = null;
let debugEl = null;
let onboardingEl = null;

export function initUI() {
    statusEl = document.getElementById('status-info');
    debugEl = document.getElementById('debug-info');
    onboardingEl = document.getElementById('onboarding');

    // 标题和生日祝福统一由 CONFIG.text 控制，换文案不用翻 HTML
    const heading = document.querySelector('#ui-layer h1');
    if (heading && CONFIG.text?.title) heading.textContent = CONFIG.text.title;

    const greeting = document.getElementById('greeting');
    if (greeting) {
        if (CONFIG.text?.greeting) greeting.textContent = CONFIG.text.greeting;
        else greeting.remove();
    }

    const fileInput = document.getElementById('file-input');
    const folderInput = document.getElementById('folder-input');

    // 显式「点按钮 -> 点 input」。不再依赖 <label> 包 input 的默认转发，
    // 那套转发在部分浏览器 / 扩展里会被吃掉，表现就是按钮点了完全没反应。
    document.getElementById('file-btn').addEventListener('click', () => fileInput.click());
    document.getElementById('folder-btn').addEventListener('click', () => folderInput.click());

    fileInput.addEventListener('change', handleImageUpload);
    folderInput.addEventListener('change', handleImageUpload);
    document.getElementById('save-btn').addEventListener('click', onSave);
    document.getElementById('help-btn').addEventListener('click', () => toggleOnboarding(true));

    // 锁定形态：手势再怎么比划也不换形态，只有捏合还能翻照片
    document.getElementById('shape-btn')?.addEventListener('click', () => {
        const current = STATE.locked ? STATE.lockedMode : STATE.mode;
        chooseShape(current === 'CAKE' ? 'TREE' : 'CAKE');
    });
    syncShapeButton();

    const lockBtn = document.getElementById('lock-btn');
    if (lockBtn) {
        lockBtn.addEventListener('click', () => toggleLock());
    }
    document.getElementById('onboarding-close').addEventListener('click', () => toggleOnboarding(false));

    // 引导层是盖住整屏的模态框，开着的时候点右上角按钮不会有任何反应。
    // 点空白处也关掉它，免得让人以为按钮坏了。
    onboardingEl.addEventListener('click', (e) => {
        if (e.target === onboardingEl) toggleOnboarding(false);
    });

    // 直接把照片拖进窗口也可以
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
        e.preventDefault();
        const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
        if (files.length) handleImageUpload({ target: { files, value: '' } });
    });

    // photos.js 加载照片时发过来的提示
    window.addEventListener('tree:photos', (e) => toast(e.detail && e.detail.message));

    window.addEventListener('keydown', onKeyDown);

    if (!isDemoMode() && !hasSeenOnboarding()) toggleOnboarding(true);
}

/* ---------- 轻提示 ---------- */

let toastTimer = null;

function toast(message) {
    if (!message) return;
    let el = document.getElementById('toast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'toast';
        document.body.appendChild(el);
    }
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

/* ---------- 首次引导 ---------- */

function hasSeenOnboarding() {
    // 隐私模式下 localStorage 会直接抛异常，读不到就当没看过，无伤大雅
    try {
        return localStorage.getItem(SEEN_KEY) === '1';
    } catch {
        return false;
    }
}

function toggleOnboarding(show) {
    if (!onboardingEl) return;
    onboardingEl.hidden = !show;

    if (show) return;
    try {
        localStorage.setItem(SEEN_KEY, '1');
    } catch {
        // 存不下就算了，下次再弹一遍也不是什么大问题
    }
}

/* ---------- 保存图片 ---------- */

async function onSave(e) {
    const btn = e.currentTarget;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Saving…';

    try {
        const ok = await saveImage();
        btn.textContent = ok ? 'Saved' : 'Failed';
    } catch (err) {
        console.error('[tree] 保存图片失败', err);
        btn.textContent = 'Failed';
    }

    setTimeout(() => {
        btn.textContent = label;
        btn.disabled = false;
    }, 1600);
}

/* ---------- 快捷键 ---------- */

function onKeyDown(e) {
    // 在输入框里打字时不触发快捷键
    if (e.target instanceof HTMLInputElement) return;
    // 放过一切组合键：Cmd/Ctrl+S 是「保存网页」，不该把树炸开；
    // Cmd+H 是 macOS 的隐藏窗口，Ctrl+D 是加书签，都不该被我们截胡。
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // 演示模式接管了形态切换，按键掺和进来只会打架
    if (isDemoMode()) return;

    if (e.key === 'Escape') {
        toggleOnboarding(false);
        return;
    }

    switch (e.key.toLowerCase()) {
        case 'h':
            // 隐藏全部 UI，方便截图 / 录屏当壁纸
            document.body.classList.toggle('ui-hidden-all');
            break;
        case 'd':
            // 手势调试数值默认藏起来，需要调阈值时按 D 打开
            document.body.classList.toggle('debug-visible');
            break;
        case 't':
            STATE.mode = 'TREE';
            STATE.focusTarget = null;
            break;
        case 's':
            STATE.mode = 'SCATTER';
            STATE.focusTarget = null;
            break;
        case 'l':
            toggleLock();
            break;
        case 'c':
            // 没有摄像头时也能直接看生日蛋糕
            STATE.mode = 'CAKE';
            STATE.focusTarget = null;
            syncShapeButton();
            break;
    }
}

/**
 * 锁定 / 解锁当前形态。
 * 锁定后 processGestures 会忽略握拳、张开、比心，只放行捏合看照片。
 */
export function toggleLock(force) {
    const next = typeof force === 'boolean' ? force : !STATE.locked;
    STATE.locked = next;

    if (next) {
        // 正处在看照片状态时锁定，回到锁定的基础形态
        STATE.lockedMode = STATE.mode === 'FOCUS' ? STATE.lockedMode || 'TREE' : STATE.mode;
        if (STATE.mode === 'FOCUS') {
            STATE.mode = STATE.lockedMode;
            STATE.focusTarget = null;
        }
    }

    syncLockButton(next);
    syncShapeButton();
    toast(next ? '形态已锁定 · 仍可捏合看照片' : '形态已解锁');
}

/** 同步「锁定形态」按钮的外观。 */
function syncLockButton(locked) {
    const btn = document.getElementById('lock-btn');
    if (!btn) return;
    btn.textContent = locked ? '已锁定' : '锁定形态';
    btn.setAttribute('aria-pressed', String(locked));
    btn.classList.toggle('is-off', locked);
}

/**
 * 手动选形态：切过去并顺手锁定。
 *
 * 比心识别终究依赖摄像头和手型，万一对方做不出来，这个按钮是兜底 ——
 * 点一下就直接停在某个形态上，不用再做手势。
 */
export function chooseShape(shape) {
    STATE.mode = shape;
    STATE.focusTarget = null;
    STATE.locked = true;
    STATE.lockedMode = shape;
    syncLockButton(true);
    syncShapeButton();
    toast(shape === 'CAKE' ? '已切到生日蛋糕 · 并锁定形态' : '已切到圣诞树 · 并锁定形态');
}

/** 形态按钮的文字跟着当前锁定形态走。 */
export function syncShapeButton() {
    const btn = document.getElementById('shape-btn');
    if (!btn) return;
    const isCake = (STATE.locked ? STATE.lockedMode : STATE.mode) === 'CAKE';
    btn.textContent = isCake ? '形态 · 蛋糕' : '形态 · 树';
    btn.setAttribute('aria-pressed', String(isCake));
}

/* ---------- 状态显示 ---------- */

/** 面向用户的一行提示。 */
export function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
}

/** 手势原始数值，只有按过 D 才可见。 */
export function setDebug(text) {
    if (debugEl) debugEl.textContent = text;
}

export function hideLoader() {
    const loader = document.getElementById('loader');
    if (!loader) return;
    loader.style.opacity = '0';
    setTimeout(() => loader.remove(), 800);
}

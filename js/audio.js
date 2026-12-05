/**
 * 背景音乐。
 *
 * 浏览器的自动播放策略决定了「打开页面就响」是不可能的：必须有一次真实交互。
 * 所以这里在第一次 pointerdown / keydown 之后再淡入，并且记住用户上次的开关。
 */
const STORAGE_KEY = 'grand-luxury-tree:music';
const TARGET_VOLUME = 0.35;

export function initBackgroundMusic() {
    const audio = document.getElementById('bgm');
    const button = document.getElementById('music-btn');
    if (!audio) return;

    let playing = false;
    let wanted = localStorage.getItem(STORAGE_KEY) !== 'off';
    let fadeTimer = null;

    const syncButton = () => {
        if (!button) return;
        button.textContent = wanted ? 'Music On' : 'Music Off';
        button.setAttribute('aria-pressed', String(wanted));
        button.classList.toggle('is-off', !wanted);
    };

    const fadeTo = (target, ms = 1200) => {
        clearInterval(fadeTimer);
        const steps = Math.max(1, Math.round(ms / 60));
        const from = audio.volume;
        let i = 0;
        fadeTimer = setInterval(() => {
            i += 1;
            audio.volume = Math.min(1, Math.max(0, from + (target - from) * (i / steps)));
            if (i >= steps) clearInterval(fadeTimer);
        }, 60);
    };

    const start = () => {
        if (!wanted || playing) return;
        // 整首放完后再点，要从头开始，而不是卡在结尾
        if (audio.ended || (audio.duration && audio.currentTime > audio.duration - 0.2)) audio.currentTime = 0;
        audio.volume = 0;
        const promise = audio.play();
        const ok = () => {
            playing = true;
            fadeTo(TARGET_VOLUME);
        };
        if (promise && typeof promise.then === 'function') promise.then(ok).catch(() => {});
        else ok();
    };

    const stop = () => {
        playing = false;
        fadeTo(0, 400);
        setTimeout(() => {
            if (!playing) audio.pause();
        }, 420);
    };

    // 整首放完：标记为关，按钮变成 Music Off，点一下可以重头再放
    audio.addEventListener('ended', () => {
        playing = false;
        wanted = false;
        localStorage.setItem(STORAGE_KEY, 'off');
        syncButton();
    });

    button?.addEventListener('click', () => {
        wanted = !wanted;
        localStorage.setItem(STORAGE_KEY, wanted ? 'on' : 'off');
        if (wanted) start();
        else stop();
        syncButton();
    });

    // 第一次真实交互时开播（移动端只认手势里的 play()）
    const kick = () => {
        document.removeEventListener('pointerdown', kick);
        document.removeEventListener('keydown', kick);
        start();
    };
    document.addEventListener('pointerdown', kick);
    document.addEventListener('keydown', kick);

    syncButton();
}

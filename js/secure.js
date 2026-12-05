/**
 * 加密照片：照片在构建时用密码派生的密钥加密成 .bin，
 * 浏览器里输对密码才解得开。服务器上不存在明文照片。
 *
 * 派生：PBKDF2-HMAC-SHA256（迭代次数写在 manifest 里）
 * 加密：AES-256-GCM（每个文件独立随机 IV，密文尾部带 16 字节 tag）
 */
const SECURE_DIR = './images/secure';
const MANIFEST_URL = `${SECURE_DIR}/manifest.json`;

/** 有加密清单就返回它，否则返回 null（说明这份部署用的是明文 manifest.json）。 */
export async function readSecureManifest() {
    try {
        // 换密码时清单内容会变，必须绕过缓存，否则会拿旧的 salt 去派生密钥。
        const res = await fetch(`${MANIFEST_URL}?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return null;
        const m = await res.json();
        return m && Array.isArray(m.files) && m.files.length ? m : null;
    } catch {
        return null;
    }
}

function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

async function deriveKey(password, kdf) {
    const base = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(password),
        'PBKDF2',
        false,
        ['deriveKey']
    );
    return crypto.subtle.deriveKey(
        {
            name: 'PBKDF2',
            salt: b64ToBytes(kdf.salt),
            iterations: kdf.iter,
            hash: kdf.hash || 'SHA-256',
        },
        base,
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt']
    );
}

/**
 * 解密全部照片，返回可直接交给 handleImageUpload 的 File 列表。
 * 密码错时 WebCrypto 抛 OperationError —— 调用方当成「密码不对」处理。
 */
export async function decryptPhotos(manifest, password) {
    const key = await deriveKey(password, manifest.kdf);

    // 换密码 / 重新加密后 .bin 的文件名不变、内容全变。旧的缓存密文解出来必然
    // 校验失败，会被误报成「密码不对」。所以把本次部署的 salt 当版本号拼进 URL，
    // 每次重新加密都是一个全新的地址，浏览器不可能拿到上一次的密文。
    const version = encodeURIComponent(manifest.kdf.salt);

    return Promise.all(manifest.files.map(async (entry, i) => {
        const res = await fetch(`${SECURE_DIR}/${entry.name}?v=${version}`);
        if (!res.ok) throw new Error(`下载失败：${entry.name}`);
        const raw = await res.arrayBuffer();
        const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: b64ToBytes(entry.iv) },
            key,
            raw
        );
        const index = String(i + 1).padStart(3, '0');
        return new File([plain], `photo-${index}.jpg`, { type: 'image/jpeg' });
    }));
}

/**
 * 密码框。解锁成功把 File[] 交给 onUnlocked；点「先随便看看」交给 onSkip。
 * 可以重复调用（比如先跳过、之后又点「输入口令」回来），监听只绑定一次。
 */
let gateHandlers = null;
let gateBound = false;

export function showUnlockGate(manifest, handlers) {
    const gate = document.getElementById('unlock-gate');
    if (!gate) return;

    gateHandlers = handlers;
    gate.hidden = false;
    gate.classList.add('show');

    if (gateBound) {
        gate.querySelector('#unlock-input').value = '';
        gate.querySelector('#unlock-error').textContent = '';
        gate.querySelector('#unlock-input').focus();
        return;
    }
    gateBound = true;

    const form = gate.querySelector('#unlock-form');
    const input = gate.querySelector('#unlock-input');
    const button = gate.querySelector('#unlock-submit');
    const error = gate.querySelector('#unlock-error');
    const skip = gate.querySelector('#unlock-skip');

    input.value = '';
    error.textContent = '';
    input.focus();

    let busy = false;

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;

        // 从聊天软件里复制过来的口令常带首尾空格、换行甚至全角空格；口令本身
        // 不含空白，所以直接全去掉，别让复制粘贴的锅算到密码上。
        const password = input.value.replace(/[\s\u3000]+/g, '');
        if (!password) {
            error.textContent = '先输密码';
            return;
        }

        busy = true;
        error.textContent = '';
        button.disabled = true;
        button.textContent = '解锁中…';

        try {
            const files = await decryptPhotos(manifest, password);
            close();
            gateHandlers.onUnlocked(files);
        } catch (err) {
            // GCM 认证失败 = 密码不对；网络错误则照实说
            const isAuthFail = err && err.name === 'OperationError';
            error.textContent = isAuthFail ? '密码不对，再试一次（全小写，中间没有空格）' : `打开失败：${err.message}`;
            input.select();
        } finally {
            busy = false;
            button.disabled = false;
            button.textContent = '解锁';
        }
    });

    skip.addEventListener('click', () => {
        close();
        gateHandlers.onSkip();
    });

    function close() {
        gate.hidden = true;
        gate.classList.remove('show');
    }
}

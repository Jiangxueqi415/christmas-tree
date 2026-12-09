/**
 * 树身：装饰物（方块 / 球 / 拐杖糖）、顶端的星星、悬浮金尘。
 *
 * 装饰物和金尘全部走 InstancedMesh：同一种「几何体 + 材质」的组合只提交一次
 * draw call。合起来 3500 个粒子从 3500 次 draw call 降到 6 次，
 * 这是中低端设备能跑满帧的关键。
 */
import * as THREE from 'three';
import { CONFIG, STATE } from './config.js';
import { burst, trail } from './fireworks.js';
import { mainGroup, camera, clock } from './scene.js';
import { Particle, particleSystem, registerInstancedMesh } from './particle.js';
import { createCaneTexture } from './utils.js';
import { cakeRadiusAt } from './cake.js';
import { CANDLE_GLYPHS } from './candle-shapes.js';

let star = null;

export function createTree() {
    const caneCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, -0.5, 0),
        new THREE.Vector3(0, 0.3, 0),
        new THREE.Vector3(0.1, 0.5, 0),
        new THREE.Vector3(0.3, 0.4, 0),
    ]);

    const geo = {
        sphere: new THREE.SphereGeometry(0.5, 32, 32),
        box: new THREE.BoxGeometry(0.55, 0.55, 0.55),
        cane: new THREE.TubeGeometry(caneCurve, 16, 0.08, 8, false),
    };

    const mat = {
        gold: new THREE.MeshStandardMaterial({
            color: CONFIG.colors.champagneGold,
            metalness: 1.0, roughness: 0.1,
            envMapIntensity: 2.0,
            emissive: 0x443300, emissiveIntensity: 0.3,
        }),
        green: new THREE.MeshStandardMaterial({
            color: CONFIG.colors.deepGreen,
            metalness: 0.2, roughness: 0.8,
            emissive: 0x002200, emissiveIntensity: 0.2,
        }),
        red: new THREE.MeshPhysicalMaterial({
            color: CONFIG.colors.accentRed,
            metalness: 0.3, roughness: 0.2, clearcoat: 1.0,
            emissive: 0x330000,
        }),
        cane: new THREE.MeshStandardMaterial({ map: createCaneTexture(), roughness: 0.4 }),
    };

    // 每种装饰物的出现权重，加起来是 1
    const kinds = [
        { type: 'BOX',          geo: geo.box,    mat: mat.green, weight: 0.40 },
        { type: 'GOLD_BOX',     geo: geo.box,    mat: mat.gold,  weight: 0.30 },
        { type: 'GOLD_SPHERE',  geo: geo.sphere, mat: mat.gold,  weight: 0.22 },
        { type: 'RED',          geo: geo.sphere, mat: mat.red,   weight: 0.05 },
        { type: 'CANE',         geo: geo.cane,   mat: mat.cane,  weight: 0.03 },
    ];

    // InstancedMesh 的容量必须提前确定，所以先掷骰子决定每种各有几个
    const assignments = rollKinds(kinds, CONFIG.particles.count);

    kinds.forEach((kind, k) => {
        const total = assignments[k];
        if (!total) return;

        const instanced = makeInstancedMesh(kind.geo, kind.mat, total);

        for (let i = 0; i < total; i++) {
            const holder = new THREE.Object3D();
            holder.scale.setScalar(0.4 + Math.random() * 0.5);
            holder.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
            particleSystem.push(new Particle(holder, kind.type, false, { mesh: instanced, index: i }));
        }
    });

    createGarlands();
    createCakeDigit();
    createGroundGlow();

    star = createStar();
    mainGroup.add(star);
    createStarHalo();
}

/** 按权重把 total 个名额分配给各种装饰物。 */
function rollKinds(kinds, total) {
    const counts = new Array(kinds.length).fill(0);

    for (let i = 0; i < total; i++) {
        let r = Math.random();
        let k = 0;
        while (k < kinds.length - 1 && (r -= kinds[k].weight) >= 0) k++;
        counts[k]++;
    }

    return counts;
}

function makeInstancedMesh(geometry, material, count) {
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // 粒子散开后会远超初始包围球，交给 GPU 画就好，不值得每帧重算
    mesh.frustumCulled = false;
    mainGroup.add(mesh);
    return registerInstancedMesh(mesh);
}

/**
 * 让星星始终正对镜头。
 *
 * 星星是一个沿 Z 轴挤出的扁平五角星，而整棵树是持续自转的 —— 每转过 90°
 * 就会看到它的侧面，变成一块没有形状的金片。做成 billboard 之后，
 * 无论树怎么转、用户怎么拖动视角，星星都保持完整的五角形。
 */
let orbitAngle = 0;
let orbitBlend = 0;

/**
 * 星星：树顶慢慢呼吸；变成蛋糕时飞到外圈绕着蛋糕转。
 * orbitBlend 是 0→1 的过渡，避免形态切换瞬间星星瞬移。
 */
export function updateStar(dt = 0.016) {
    if (!star) return;

    const cakeMode = displayMode() === 'CAKE';
    const treeTopY = CONFIG.particles.treeHeight / 2 + 1.2;

    orbitBlend += ((cakeMode ? 1 : 0) - orbitBlend) * Math.min(1, dt * 1.8);
    if (cakeMode) orbitAngle += dt * 1.05;

    const ringRadius = 14.6;
    const orbitX = Math.cos(orbitAngle) * ringRadius;
    const orbitZ = Math.sin(orbitAngle) * ringRadius;
    const orbitY = 3.6 + Math.sin(orbitAngle * 1.7) * 1.1;

    star.position.set(
        orbitX * orbitBlend,
        treeTopY + (orbitY - treeTopY) * orbitBlend,
        orbitZ * orbitBlend,
    );

    // 星星是 Sprite 之外的挤出几何体，必须自己转向镜头
    star.lookAt(camera.position);

    const pulse = Math.sin(clock.elapsedTime * 1.6);
    star.material.emissiveIntensity = 1.15 + 0.45 * pulse;

    if (starHalo) {
        starHalo.position.copy(star.position);
        starHalo.scale.setScalar(6.4 + 0.7 * pulse);
        starHalo.material.opacity = 0.46 + 0.12 * pulse;
    }
}

/* ------------------------------------------------------------------ *
 * 华丽度：金色彩带 + 螺旋彩灯 + 树顶星辉 + 地面光池
 * ------------------------------------------------------------------ */

let garlandSets = [];
let cakeDigit = null;
let cakeDigitFade = 0;
const _digitQuat = new THREE.Quaternion();
const _digitEuler = new THREE.Euler();
const _digitWorld = new THREE.Vector3();
const _camWorld = new THREE.Vector3();
const _groupQuat = new THREE.Quaternion();
let starHalo = null;
let groundGlow = null;

const _bulbColor = new THREE.Color();

/** 金 / 暖白 / 橙 / 淡粉 —— 一盏一盏错开，像真的灯串。 */
const PALETTE = [0xffd9a0, 0xfff4dc, 0xffb469, 0xffd6dd];

/** 画一张径向渐变贴图，光晕 / 地面光池共用。 */
function radialTexture(stops, size = 128) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    for (const [offset, color] of stops) gradient.addColorStop(offset, color);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
}

/** 树在高度 t（0=底部，1=顶部）处的半径 —— 和粒子排布的锥面保持一致。 */
function treeRadiusAt(t) {
    return Math.max(CONFIG.particles.treeRadius * (1 - t), 0.5);
}

/**
 * 造一组灯带：若干条金色缎带（TubeGeometry）+ 每根缎带上一串会呼吸的彩灯。
 * 树和蛋糕各用一组，靠 mode 交叉淡入淡出 —— 这样同一串灯既是圣诞树的装饰，
 * 也是生日蛋糕的装饰，不用第二套材质。
 */
function createGarlandSet({ mode, y0, y1, radiusAt, turns, strands, bulbCount, tubeRadius = 0.062 }) {
    const ribbonMat = new THREE.MeshStandardMaterial({
        color: 0xffd489,
        metalness: 1.0,
        roughness: 0.28,
        emissive: 0x7a4a00,
        emissiveIntensity: 0.4,
        transparent: true,
        opacity: 1,
    });
    ribbonMat.userData.baseOpacity = 1;

    const bulbMat = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0.98,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    bulbMat.userData.baseOpacity = 0.98;

    const total = bulbCount * strands;
    const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.115, 6, 6), bulbMat, total);
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    mesh.frustumCulled = false;
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(total * 3), 3);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mainGroup.add(mesh);
    registerInstancedMesh(mesh);

    const items = [];
    const dummy = new THREE.Object3D();
    const span = y1 - y0;

    for (let s = 0; s < strands; s++) {
        const points = [];
        const steps = 150;
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const y = y0 + t * span;
            const r = radiusAt(t, y);
            const angle = s * Math.PI + t * turns * Math.PI * 2;
            points.push(new THREE.Vector3(Math.cos(angle) * r, y, Math.sin(angle) * r));
        }

        const curve = new THREE.CatmullRomCurve3(points);
        const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 220, tubeRadius, 6, false), ribbonMat);
        mainGroup.add(tube);

        for (let i = 0; i < bulbCount; i++) {
            const u = Math.min(0.999, (i + 0.5) / bulbCount);
            const point = curve.getPointAt(u);
            const index = s * bulbCount + i;

            dummy.position.copy(point);
            dummy.scale.setScalar(0.85 + Math.random() * 0.5);
            dummy.updateMatrix();
            mesh.setMatrixAt(index, dummy.matrix);

            items.push({
                index,
                phase: Math.random() * Math.PI * 2,
                speed: 1.1 + Math.random() * 2.4,
                color: PALETTE[(Math.random() * PALETTE.length) | 0],
            });
        }
    }

    return { mode, mesh, items, materials: [ribbonMat, bulbMat], fade: mode === 'TREE' ? 1 : 0 };
}

function createGarlands() {
    const h = CONFIG.particles.treeHeight;

    // 树：从锥底缠到锥顶
    garlandSets.push(createGarlandSet({
        mode: 'TREE',
        y0: -h / 2,
        y1: h / 2,
        radiusAt: (t) => treeRadiusAt(t) * 1.05 + 0.2,
        turns: 3.4,
        strands: 2,
        bulbCount: Math.max(70, Math.round(CONFIG.particles.count * 0.24)),
    }));

    // 蛋糕：贴着三层台阶绕上去，最后在数字蜡烛脚下收住
    garlandSets.push(createGarlandSet({
        mode: 'CAKE',
        y0: -11.7,
        y1: -4.4,
        radiusAt: (t, y) => cakeRadiusAt(y),
        turns: 5.4,
        strands: 1,
        bulbCount: Math.max(110, Math.round(CONFIG.particles.count * 0.2)),
        tubeRadius: 0.055,
    }));
}

const CANDLE_HEIGHT = 3.4;
const CANDLE_DEPTH = 0.5;
const CANDLE_BASE_Y = -1.5;       // 坐在蛋糕最高一层的顶面
const CANDLE_GAP = 0.62;

let flameTexture = null;


/** 蜡烛的红白斜条纹：贴图用世界坐标当 UV，斜纹在正面铺开后像绕圈的糖霜。 */
let stripeTexture = null;
function createStripeTexture() {
    if (stripeTexture) return stripeTexture;

    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fdf2e2';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = '#d13b34';
    ctx.lineWidth = size / 6;
    for (let offset = -size; offset < size * 2; offset += size / 3) {
        ctx.beginPath();
        ctx.moveTo(offset, -size * 0.2);
        ctx.lineTo(offset + size * 1.4, size * 1.2);
        ctx.stroke();
    }

    stripeTexture = new THREE.CanvasTexture(canvas);
    stripeTexture.colorSpace = THREE.SRGBColorSpace;
    stripeTexture.wrapS = THREE.RepeatWrapping;
    stripeTexture.wrapT = THREE.RepeatWrapping;
    stripeTexture.repeat.set(0.55, 0.55);
    return stripeTexture;
}

/** 火焰贴图：中心白、外圈橙，靠加色混合和 Bloom 发亮。 */
function createFlameTexture() {
    if (flameTexture) return flameTexture;

    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    // 竖向拉长的水滴：用两段渐变叠出「亮芯 + 暖边」
    const grad = ctx.createRadialGradient(size / 2, size * 0.58, 2, size / 2, size * 0.58, size * 0.46);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.28, 'rgba(255,236,170,0.95)');
    grad.addColorStop(0.62, 'rgba(255,150,40,0.55)');
    grad.addColorStop(1, 'rgba(255,90,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    flameTexture = new THREE.CanvasTexture(canvas);
    flameTexture.colorSpace = THREE.SRGBColorSpace;
    return flameTexture;
}

/**
 * 蛋糕顶上的「19」——两个字都是挤出的实体，像两根数字蜡烛。
 * 用字体轮廓挤出，所以有厚度、侧面和倒角，转动时能看出体积；
 * 每个字头顶插一朵火焰。
 */

/**
 * 当前画面该当成哪种形态。
 * 锁定时捏合看照片（STATE.mode === 'FOCUS'）场景仍要留在锁定的形状里，
 * 所以这里把 FOCUS 还原成 lockedMode。
 */
function displayMode() {
    if (STATE.locked && STATE.mode === 'FOCUS') return STATE.lockedMode || 'TREE';
    return STATE.mode;
}

function createCakeDigit() {
    const group = new THREE.Group();

    // 把归一化轮廓（0..1，y 向上）铺成一行，整体宽度 CANDLE_WIDTH
    const GAP = 0.22;
    const totalAspect = CANDLE_GLYPHS.reduce((sum, g) => sum + g.aspect, 0) + GAP * (CANDLE_GLYPHS.length - 1);
    const scale = 5.6 / totalAspect;

    const waxMaterial = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: createStripeTexture(),
        roughness: 0.72,
        metalness: 0.0,
        emissive: 0x2a1508,
        emissiveIntensity: 0.35,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 1,
        // 蜡烛永远压在场景最上层：彩带从它前面掠过时不会在蜡体上切出一条黑线
        depthTest: false,
        depthWrite: false,
    });

    const flames = [];
    let cursor = -totalAspect / 2;

    for (const glyph of CANDLE_GLYPHS) {
        const cx = (cursor + glyph.aspect / 2) * scale;

        const shape = new THREE.Shape(glyph.outer.map(([x, y]) => new THREE.Vector2(
            cx + (x - glyph.aspect / 2) * scale,
            y * scale
        )));
        for (const hole of glyph.holes) {
            shape.holes.push(new THREE.Path(hole.slice().reverse().map(([x, y]) => new THREE.Vector2(
                cx + (x - glyph.aspect / 2) * scale,
                y * scale
            ))));
        }

        const geometry = new THREE.ExtrudeGeometry(shape, {
            depth: CANDLE_DEPTH,
            curveSegments: 1,
            bevelEnabled: true,
            bevelThickness: 0.05,
            bevelSize: 0.05,
            bevelSegments: 1,
            steps: 1,
        });
        geometry.translate(0, 0, -CANDLE_DEPTH / 2);

        const wax = new THREE.Mesh(geometry, waxMaterial);
        wax.position.y = CANDLE_BASE_Y;
        wax.renderOrder = 8;
        group.add(wax);

        const flame = new THREE.Sprite(new THREE.SpriteMaterial({
            map: createFlameTexture(),
            color: new THREE.Color(1.45, 0.95, 0.42),
            transparent: true,
            depthWrite: false,
            depthTest: false,
        }));
        flame.scale.set(0.85, 1.3, 1);
        flame.position.set(cx, CANDLE_BASE_Y + CANDLE_HEIGHT + 0.1, CANDLE_DEPTH / 2 + 0.1);
        flame.renderOrder = 9;
        flame.userData.baseScale = { x: 0.85, y: 1.3 };
        flame.userData.phase = cx * 7;
        group.add(flame);
        flames.push(flame);

        cursor += glyph.aspect + GAP;
    }

    mainGroup.add(group);
    cakeDigit = group;

    return { group, flames };
}


const _flameWorld = new THREE.Vector3();
let flameSparkAcc = 0;
let flameSparkTick = 0;

function updateCakeFlames(elapsed, dt = 0.016) {
    if (!cakeDigit) return;

    // 仙女棒：每 1/50 秒朝上撒一小撮火星，两个火苗轮流来
    flameSparkAcc += dt;
    const step = 1 / 50;
    let emit = 0;
    while (flameSparkAcc >= step) {
        flameSparkAcc -= step;
        emit++;
        flameSparkTick++;
    }

    let index = 0;
    for (const child of cakeDigit.children) {
        if (!child.isSprite) continue;
        const flicker = 0.86 + 0.18 * Math.sin(elapsed * 11 + child.userData.phase)
                              + 0.07 * Math.sin(elapsed * 23.7 + child.userData.phase * 1.7);
        const base = child.userData.baseScale || { x: 0.85, y: 1.3 };
        child.scale.set(base.x * flicker, base.y * (0.92 + 0.16 * flicker), 1);
        child.position.x += Math.sin(elapsed * 7 + child.userData.phase) * 0.0015;

        // 两个火苗轮流撒火星：每隔一次发射轮到另一根，视觉上两根都在冒
        for (let n = 0; n < emit; n++) {
            if ((flameSparkTick + index + n) % 2 !== 0) continue;
            child.getWorldPosition(_flameWorld);
            trail(_flameWorld, 1, 0.55);
        }
        index++;
    }
}

/** 每帧更新彩灯亮度；写入 HDR 颜色让 Bloom 把亮的那几颗烧出光晕。 */
export function updateGarlands(elapsed, dt = 0.016) {
    for (const set of garlandSets) {
        const target = displayMode() === set.mode ? 1 : 0;
        set.fade += (target - set.fade) * Math.min(1, dt * 3.2);
        for (const material of set.materials) material.opacity = set.fade * material.userData.baseOpacity;

        const { mesh, items } = set;
        for (const item of items) {
            const twinkle = 0.5 + 0.5 * Math.sin(elapsed * item.speed + item.phase);
            _bulbColor.setHex(item.color).multiplyScalar(0.32 + 0.95 * twinkle);
            mesh.instanceColor.setXYZ(item.index, _bulbColor.r, _bulbColor.g, _bulbColor.b);
        }
        mesh.instanceColor.needsUpdate = true;
    }

    if (cakeDigit) {
        const target = displayMode() === 'CAKE' ? 1 : 0;
        cakeDigitFade += (target - cakeDigitFade) * Math.min(1, dt * 3.4);
        cakeDigit.visible = cakeDigitFade > 0.02;
        if (cakeDigit.visible) {
            cakeDigit.traverse((child) => {
                if (child.material) child.material.opacity = cakeDigitFade;
            });

            // 只绕 Y 轴朝向相机：既保住 3D 厚度，又不会转到侧面变成一条线
            mainGroup.getWorldQuaternion(_groupQuat);
            _digitEuler.setFromQuaternion(_groupQuat, 'YXZ');
            cakeDigit.getWorldPosition(_digitWorld);
            camera.getWorldPosition(_camWorld);
            const worldYaw = Math.atan2(_camWorld.x - _digitWorld.x, _camWorld.z - _digitWorld.z);
            const targetYaw = worldYaw - _digitEuler.y;
            let delta = targetYaw - cakeDigit.rotation.y;
            delta = Math.atan2(Math.sin(delta), Math.cos(delta)); // 走最短一边
            cakeDigit.rotation.y += delta * Math.min(1, dt * 4.5);

            updateCakeFlames(elapsed, dt);
        }
    }

    // 树散了，地上那圈光也该跟着散
    const treeSet = garlandSets.find((set) => set.mode === 'TREE');
    if (groundGlow) groundGlow.material.opacity = 0.34 * (treeSet ? treeSet.fade : 1);
}

/** 树顶星星背后的一团光，让金色星芒有「溢出」感。 */
function createStarHalo() {
    const texture = radialTexture([
        [0.0, 'rgba(255,246,222,0.95)'],
        [0.28, 'rgba(255,222,150,0.45)'],
        [0.62, 'rgba(255,196,110,0.12)'],
        [1.0, 'rgba(255,170,80,0)'],
    ]);

    const material = new THREE.SpriteMaterial({
        map: texture,
        color: 0xffffff,
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
    });

    starHalo = new THREE.Sprite(material);
    starHalo.scale.setScalar(6.6);
    starHalo.position.set(0, CONFIG.particles.treeHeight / 2 + 1.2, 0);
    mainGroup.add(starHalo);
}

/** 树下的一圈暖光，像灯照在地板上。 */
function createGroundGlow() {
    const texture = radialTexture([
        [0.0, 'rgba(255,222,170,0.42)'],
        [0.30, 'rgba(255,190,110,0.16)'],
        [0.65, 'rgba(255,170,90,0.03)'],
        [1.0, 'rgba(255,150,60,0)'],
    ], 256);

    const material = new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        opacity: 0.34,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });

    groundGlow = new THREE.Mesh(new THREE.PlaneGeometry(26, 26), material);
    groundGlow.rotation.x = -Math.PI / 2;
    groundGlow.position.y = -CONFIG.particles.treeHeight / 2 - 0.1;
    mainGroup.add(groundGlow);
}

function createStar() {
    const shape = new THREE.Shape();
    const points = 5;
    const outerRadius = 1.5;
    const innerRadius = 0.7;

    for (let i = 0; i < points * 2; i++) {
        const angle = (i * Math.PI) / points + Math.PI / 2;
        const r = i % 2 === 0 ? outerRadius : innerRadius;
        const x = Math.cos(angle) * r;
        const y = Math.sin(angle) * r;
        if (i === 0) shape.moveTo(x, y);
        else shape.lineTo(x, y);
    }
    shape.closePath();

    const geometry = new THREE.ExtrudeGeometry(shape, {
        depth: 0.4,
        bevelEnabled: true,
        bevelThickness: 0.1,
        bevelSize: 0.1,
        bevelSegments: 2,
    });
    geometry.center();

    const material = new THREE.MeshStandardMaterial({
        color: 0xffdd88,
        emissive: 0xffaa00, emissiveIntensity: 1.0,
        metalness: 1.0, roughness: 0,
    });

    const star = new THREE.Mesh(geometry, material);
    star.position.set(0, CONFIG.particles.treeHeight / 2 + 1.2, 0);
    return star;
}

/** 悬浮的金色尘埃，只在「散开」状态下可见。 */
export function createDust() {
    const count = CONFIG.particles.dustCount;
    if (!count) return;

    const geometry = new THREE.TetrahedronGeometry(0.08, 0);
    const material = new THREE.MeshBasicMaterial({ color: 0xffeebb, transparent: true, opacity: 0.8 });
    const instanced = makeInstancedMesh(geometry, material, count);

    for (let i = 0; i < count; i++) {
        const holder = new THREE.Object3D();
        holder.scale.setScalar(0.5 + Math.random());
        particleSystem.push(new Particle(holder, 'DUST', true, { mesh: instanced, index: i }));
    }
}

const _burstOrigin = new THREE.Vector3();
let celebratePrevMode = 'TREE';
let celebrateTimer = 0;
let trailTimer = 0;

/**
 * 蛋糕形态的庆祝：刚变形时炸一朵大的，之后星星每绕一段就放一朵小的。
 * 星星在 CAKE 时会沿外圈环绕（见 updateStar），所以小烟花会跟着星星走。
 */
export function updateCelebration(dt) {
    const currentMode = displayMode();
    if (currentMode !== celebratePrevMode) {
        if (currentMode === 'CAKE') {
            burst(new THREE.Vector3(0, 2.2, 0), 210, 15);
            celebrateTimer = 0.55;
        }
        celebratePrevMode = currentMode;
    }

    if (currentMode !== 'CAKE') return;

    celebrateTimer -= dt;
    if (celebrateTimer <= 0) {
        celebrateTimer = 1.15;
        if (star) {
            _burstOrigin.copy(star.position);
            burst(_burstOrigin, 46, 9.5);
        }
    }

    // 星星的仙女棒拖尾：按时间累积发射，保证在任何帧率下密度都一样
    if (star) {
        trailTimer += dt;
        const step = 1 / 90;
        while (trailTimer >= step) {
            trailTimer -= step;
            trail(star.position, 1, 0.42);
        }
    }
}

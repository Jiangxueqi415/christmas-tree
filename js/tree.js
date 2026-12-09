/**
 * 树身：装饰物（方块 / 球 / 拐杖糖）、顶端的星星、悬浮金尘。
 *
 * 装饰物和金尘全部走 InstancedMesh：同一种「几何体 + 材质」的组合只提交一次
 * draw call。合起来 3500 个粒子从 3500 次 draw call 降到 6 次，
 * 这是中低端设备能跑满帧的关键。
 */
import * as THREE from 'three';
import { CONFIG, STATE } from './config.js';
import { mainGroup, camera, clock } from './scene.js';
import { Particle, particleSystem, registerInstancedMesh } from './particle.js';
import { createCaneTexture } from './utils.js';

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
    createGroundGlow();
    createCakeBody();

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
export function updateStar() {
    if (!star) return;

    // 蛋糕形态时星星降到蜡烛正上方，像插在蛋糕上的星形烟花；
    // 回到树形再慢慢升回树顶
    const cakeMode = STATE.mode === 'CAKE';
    const targetY = cakeMode ? 4.6 : CONFIG.particles.treeHeight / 2 + 1.2;
    star.position.y += (targetY - star.position.y) * 0.06;
    if (starHalo) starHalo.position.y += (targetY - starHalo.position.y) * 0.06;

    star.lookAt(camera.position);

    // 轻微的明暗呼吸，让树顶不至于死板
    const pulse = Math.sin(clock.elapsedTime * 1.6);
    star.material.emissiveIntensity = 1.15 + 0.45 * pulse;

    if (starHalo) {
        starHalo.scale.setScalar(6.4 + 0.7 * pulse);
        starHalo.material.opacity = 0.46 + 0.12 * pulse;
    }
}

/* ------------------------------------------------------------------ *
 * 华丽度：金色彩带 + 螺旋彩灯 + 树顶星辉 + 地面光池
 * ------------------------------------------------------------------ */

let garlandBulbs = null;
let starHalo = null;
let groundGlow = null;
let garlandMaterials = [];
let garlandFade = 1;

const _bulbColor = new THREE.Color();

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
 * 沿树身缠两条金色缎带，缎带上串一圈会呼吸的彩灯。
 * 缎带是 TubeGeometry，两条只有 2 个 draw call；彩灯是一个 InstancedMesh，
 * 每帧只改 instanceColor（不动矩阵），所以 500 多颗灯几乎不增加 CPU 成本。
 */
function createGarlands() {
    const h = CONFIG.particles.treeHeight;
    const strands = 2;
    const turns = 3.4;
    const bulbsPerStrand = Math.max(70, Math.round(CONFIG.particles.count * 0.24));
    const total = bulbsPerStrand * strands;

    const ribbonMat = new THREE.MeshStandardMaterial({
        color: 0xffd489,
        metalness: 1.0,
        roughness: 0.28,
        emissive: 0x7a4a00,
        emissiveIntensity: 0.4,
        transparent: true,
        opacity: 1,
    });

    const bulbMat = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0.98,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });

    bulbMat.transparent = true;
    garlandMaterials = [ribbonMat, bulbMat];

    const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.115, 6, 6), bulbMat, total);
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    mesh.frustumCulled = false;
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(total * 3), 3);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mainGroup.add(mesh);
    registerInstancedMesh(mesh);

    // 金 / 暖白 / 橙 / 淡粉 —— 一盏一盏错开，像真的灯串
    const palette = [0xffd9a0, 0xfff4dc, 0xffb469, 0xffd6dd];
    const items = [];
    const dummy = new THREE.Object3D();

    for (let s = 0; s < strands; s++) {
        const points = [];
        const steps = 150;
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const y = t * h - h / 2;
            const r = treeRadiusAt(t) * 1.05 + 0.2;
            const angle = s * Math.PI + t * turns * Math.PI * 2;
            points.push(new THREE.Vector3(Math.cos(angle) * r, y, Math.sin(angle) * r));
        }

        const curve = new THREE.CatmullRomCurve3(points);
        const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 220, 0.062, 6, false), ribbonMat);
        mainGroup.add(tube);

        for (let i = 0; i < bulbsPerStrand; i++) {
            const u = Math.min(0.999, (i + 0.5) / bulbsPerStrand);
            const point = curve.getPointAt(u);
            const index = s * bulbsPerStrand + i;

            dummy.position.copy(point);
            dummy.scale.setScalar(0.85 + Math.random() * 0.5);
            dummy.updateMatrix();
            mesh.setMatrixAt(index, dummy.matrix);

            items.push({
                index,
                phase: Math.random() * Math.PI * 2,
                speed: 1.1 + Math.random() * 2.4,
                color: palette[(Math.random() * palette.length) | 0],
            });
        }
    }

    garlandBulbs = { mesh, items };
}

/** 每帧更新彩灯亮度；写入 HDR 颜色让 Bloom 把亮的那几颗烧出光晕。 */
export function updateGarlands(elapsed, dt = 0.016) {
    if (!garlandBulbs) return;

    // 散开 / 聚焦时彩带与光池一起淡出 —— 否则树炸开后两条金链子会悬在半空
    const target = STATE.mode === 'TREE' ? 1 : 0;
    garlandFade += (target - garlandFade) * Math.min(1, dt * 3.2);
    for (const material of garlandMaterials) material.opacity = garlandFade;
    if (groundGlow) groundGlow.material.opacity = 0.34 * garlandFade;

    const { mesh, items } = garlandBulbs;
    for (const item of items) {
        const twinkle = 0.5 + 0.5 * Math.sin(elapsed * item.speed + item.phase);
        _bulbColor.setHex(item.color).multiplyScalar(0.32 + 0.95 * twinkle);
        mesh.instanceColor.setXYZ(item.index, _bulbColor.r, _bulbColor.g, _bulbColor.b);
    }
    mesh.instanceColor.needsUpdate = true;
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

/* ------------------------------------------------------------------ *
 * 蛋糕本体：三层奶油色实体 + 五根蜡烛
 * 粒子负责「装饰物」，实体负责让蛋糕一眼认得出是什么。
 * ------------------------------------------------------------------ */

let cakeBody = null;
let cakeBodyFade = 0;
let cakeFlames = [];

function createCakeBody() {
    const group = new THREE.Group();
    group.visible = false;

    const cream = new THREE.MeshStandardMaterial({
        color: 0xe8d4b4,
        roughness: 0.66,
        metalness: 0.08,
        emissive: 0x1c1206,
        emissiveIntensity: 0.2,
        transparent: true,
        opacity: 0,
        depthWrite: true,
    });

    const frosting = new THREE.MeshStandardMaterial({
        color: 0xfff6e6,
        roughness: 0.45,
        metalness: 0.05,
        emissive: 0x3a2a10,
        emissiveIntensity: 0.4,
        transparent: true,
        opacity: 0,
    });

    const plateMat = new THREE.MeshStandardMaterial({
        color: 0xc79a55,
        roughness: 0.42,
        metalness: 0.9,
        transparent: true,
        opacity: 0,
    });

    // y0/y1 与 cake.js 里的分层严格对齐，粒子才会正好包在外壁上
    const layers = [
        { r: 7.5, y0: -11.4, y1: -7.3 },
        { r: 5.2, y0: -7.3, y1: -4.1 },
        { r: 3.2, y0: -4.1, y1: -1.5 },
    ];

    for (const layer of layers) {
        const height = layer.y1 - layer.y0;
        const body = new THREE.Mesh(new THREE.CylinderGeometry(layer.r, layer.r * 1.02, height, 48, 1), cream);
        body.position.y = layer.y0 + height / 2;
        group.add(body);

        // 每层顶上加一圈奶油边，台阶感更明显
        const rim = new THREE.Mesh(new THREE.TorusGeometry(layer.r, 0.22, 8, 48), frosting);
        rim.rotation.x = Math.PI / 2;
        rim.position.y = layer.y1;
        group.add(rim);
    }

    const plate = new THREE.Mesh(new THREE.CylinderGeometry(9.9, 10.1, 0.4, 56), plateMat);
    plate.position.y = -11.65;
    group.add(plate);

    // 五根蜡烛 + 火苗
    const candleMat = new THREE.MeshStandardMaterial({
        color: 0xfff4e2, roughness: 0.5, metalness: 0.1,
        emissive: 0x33220c, emissiveIntensity: 0.4,
        transparent: true, opacity: 0,
    });
    const flameMat = new THREE.MeshBasicMaterial({
        color: 0xffc06a, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false,
    });

    for (let i = 0; i < 5; i++) {
        const angle = (i / 5) * Math.PI * 2 + 0.4;
        const x = Math.cos(angle) * 1.9;
        const z = Math.sin(angle) * 1.9;

        const candle = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.15, 3.2, 12), candleMat);
        candle.position.set(x, -1.5 + 1.6, z);
        group.add(candle);

        const flame = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 12), flameMat);
        flame.position.set(x, 2.06, z);
        flame.scale.y = 1.6;
        group.add(flame);
        cakeFlames.push(flame);
    }

    cakeBody = group;
    cakeBody.materials = [cream, frosting, plateMat, candleMat, flameMat];
    mainGroup.add(group);
}

export function updateCakeBody(dt) {
    if (!cakeBody) return;

    const target = STATE.mode === 'CAKE' ? 1 : 0;
    cakeBodyFade += (target - cakeBodyFade) * Math.min(1, dt * 2.6);
    cakeBody.visible = cakeBodyFade > 0.02;

    const [cream, frosting, plateMat, candleMat, flameMat] = cakeBody.materials;
    cream.opacity = 0.96 * cakeBodyFade;
    frosting.opacity = 0.98 * cakeBodyFade;
    plateMat.opacity = cakeBodyFade;
    candleMat.opacity = 0.98 * cakeBodyFade;
    flameMat.opacity = 0.85 * cakeBodyFade;

    // 火苗跳动
    const t = clock.elapsedTime;
    cakeFlames.forEach((flame, i) => {
        const flicker = 0.85 + 0.25 * Math.sin(t * 11 + i * 2.3) + 0.1 * Math.sin(t * 23 + i);
        flame.scale.set(1, 1.6 * flicker, 1);
        flame.material.opacity = 0.8 * cakeBodyFade * (0.85 + 0.15 * flicker);
    });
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

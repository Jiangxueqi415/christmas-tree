/**
 * 烟花：一池固定数量的发光小点，用完回收。
 *
 * 为什么要用池：烟花是一瞬间几百个点，如果每次 new 一堆 Mesh，
 * 每次触发都要重建 GPU 缓冲并制造大量垃圾对象 —— 在手机上就是一次卡顿。
 * 这里所有点共用 1 个 InstancedMesh，每个点只改矩阵和颜色，触发时零分配。
 */
import * as THREE from 'three';
import { mainGroup } from './scene.js?v=202612102047';

const POOL_SIZE = 900;
const SPARK_RADIUS = 0.1;
const GRAVITY = -8.5;
const DRAG = 0.86;

/** 金 / 暖白 / 橙 / 玫红 —— 和整页的配色保持一致 */
const PALETTE = [0xffd27a, 0xfff1cc, 0xffab5a, 0xff7f66, 0xfff8e2];

let mesh = null;
let sparks = [];
let cursor = 0;

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();

export function initFireworks() {
    const material = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 1,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });

    mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(SPARK_RADIUS, 5, 5), material, POOL_SIZE);
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(POOL_SIZE * 3), 3);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);

    // 起始状态：全部缩到 0，等于不存在
    _dummy.scale.setScalar(0);
    _dummy.updateMatrix();
    for (let i = 0; i < POOL_SIZE; i++) {
        mesh.setMatrixAt(i, _dummy.matrix);
        mesh.instanceColor.setXYZ(i, 0, 0, 0);
        sparks.push({ life: 0, maxLife: 1, pos: new THREE.Vector3(), vel: new THREE.Vector3(), hue: 0, g: GRAVITY });
    }

    mainGroup.add(mesh);
}

/**
 * 在一点炸开。
 * @param {THREE.Vector3} origin mainGroup 局部坐标
 * @param {number} count 火花数
 * @param {number} speed 初速度上限
 */
export function burst(origin, count = 90, speed = 11) {
    if (!mesh) return;

    for (let i = 0; i < count; i++) {
        const spark = sparks[cursor % POOL_SIZE];
        cursor += 1;

        // 球面均匀随机方向：z 均匀、方位角均匀，才不会在极点堆成一坨
        const z = Math.random() * 2 - 1;
        const r = Math.sqrt(Math.max(0, 1 - z * z));
        const theta = Math.random() * Math.PI * 2;
        const v = speed * (0.35 + Math.random() * 0.65);

        spark.pos.copy(origin);
        spark.pos.addScaledVector(new THREE.Vector3(r * Math.cos(theta), z, r * Math.sin(theta)), 0.25);
        spark.vel.set(Math.cos(theta) * r * v, z * v + 2.2, Math.sin(theta) * r * v);
        spark.maxLife = 0.9 + Math.random() * 1.1;
        spark.life = spark.maxLife;
        spark.hue = PALETTE[(Math.random() * PALETTE.length) | 0];
        spark.g = GRAVITY;
    }

    mesh.visible = true;
}

/** 每帧推进：重力 + 阻尼 + 颜色衰减，火花熄灭时缩到 0。 */
export function updateFireworks(dt) {
    if (!mesh) return;

    let alive = 0;

    for (let i = 0; i < POOL_SIZE; i++) {
        const spark = sparks[i];

        if (spark.life <= 0) {
            _dummy.scale.setScalar(0);
            _dummy.updateMatrix();
            mesh.setMatrixAt(i, _dummy.matrix);
            continue;
        }

        alive += 1;
        spark.life -= dt;

        spark.vel.y += spark.g * dt;
        spark.vel.multiplyScalar(Math.pow(DRAG, dt * 60));
        spark.pos.addScaledVector(spark.vel, dt);

        const k = Math.max(0, spark.life / spark.maxLife);
        // 尾巴拖一点：后期缩得更快，看起来像熄灭
        const scale = SPARK_RADIUS * (0.4 + 1.5 * k) / SPARK_RADIUS;

        _dummy.position.copy(spark.pos);
        _dummy.scale.setScalar(scale);
        _dummy.updateMatrix();
        mesh.setMatrixAt(i, _dummy.matrix);

        // 颜色写 HDR（>1），Bloom 才会把火花烧成光点
        _color.setHex(spark.hue).multiplyScalar(0.6 + 2.6 * k * k);
        mesh.instanceColor.setXYZ(i, _color.r, _color.g, _color.b);
    }

    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.needsUpdate = true;
    mesh.visible = alive > 0;
}

/**
 * 仙女棒拖尾：从一点源源不断地甩出慢慢飘散的小火星。
 * 和 burst 的区别是初速很小、几乎不受重力（g 取正值，会轻轻往上飘），
 * 生命周期也短，所以看起来是「一串跟着星星的碎光」而不是一颗炸开的烟花。
 */
export function trail(origin, count = 2, spread = 0.45) {
    if (!mesh) return;

    for (let i = 0; i < count; i++) {
        const spark = sparks[cursor % POOL_SIZE];
        cursor += 1;

        const theta = Math.random() * Math.PI * 2;
        const z = Math.random() * 2 - 1;
        const r = Math.sqrt(Math.max(0, 1 - z * z));
        const speed = 0.5 + Math.random() * 1.6;

        spark.pos.copy(origin);
        spark.pos.x += (Math.random() - 0.5) * spread;
        spark.pos.y += (Math.random() - 0.5) * spread;
        spark.pos.z += (Math.random() - 0.5) * spread;

        spark.vel.set(r * Math.cos(theta) * speed, z * speed * 0.6 + 0.35, r * Math.sin(theta) * speed);
        spark.maxLife = 0.45 + Math.random() * 0.55;
        spark.life = spark.maxLife;
        spark.hue = PALETTE[(Math.random() * PALETTE.length) | 0];
        spark.g = 0.9; // 轻轻上飘，像被热气托着
    }

    mesh.visible = true;
}

/**
 * 单个粒子的行为：在「树形」「散开」「聚焦」三种目标位置之间插值。
 */
import * as THREE from 'three';
import { CONFIG, STATE } from './config.js?v=202612102107';
import { camera, mainGroup, clock } from './scene.js?v=202612102107';
import { damp } from './utils.js?v=202612102107';
import { randomCakePoint } from './cake.js?v=202612102107';

/**
 * 复用的临时对象。
 * 原来的实现每个粒子每帧都 `new THREE.Vector3(s,s,s)`，FOCUS 模式下还要再
 * `new THREE.Matrix4().invert()` —— 3500 个粒子 × 60fps 就是每秒二十多万个
 * 一次性对象，GC 压力全浪费在这上面了。
 */
const _tmpScale = new THREE.Vector3();
const _tmpTarget = new THREE.Vector3();
const _tmpWorld = new THREE.Vector3();
const _invMatrix = new THREE.Matrix4();

/**
 * FOCUS 模式下被选中照片停在镜头正前方多远。
 * 以前是写死的世界坐标 (0, 2, 35) —— 只有相机在默认位置时才成立，
 * 用户拖一下视角，照片就跑到屏幕边角去了。现在每帧按相机朝向现算。
 */
// 锁定时看照片：照片退远一点、缩小一点，锁定的蛋糕/树才不会被照片完全挡住
const FOCUS_DISTANCE = 17;
const FOCUS_DISTANCE_LOCKED = 30;
const _focusWorld = new THREE.Vector3();
const _camDir = new THREE.Vector3();
const _camLocal = new THREE.Vector3();

/** 蛋糕形态下「19」要正对镜头时的偏航角，每帧算一次。 */
let cakeYaw = 0;

export const particleSystem = [];

/** 所有 InstancedMesh，每帧统一置一次 needsUpdate。 */
export const instancedMeshes = [];

export function registerInstancedMesh(mesh) {
    instancedMeshes.push(mesh);
    return mesh;
}

export class Particle {
    /**
     * @param {THREE.Object3D} mesh
     *   照片是真正在场景图里的 Group；装饰物和金尘则是**游离的 Object3D**
     *   —— 它不进场景图，只当一个持久的变换容器（位置 / 旋转 / 缩放），
     *   每帧把合成好的矩阵写进对应 InstancedMesh 的第 index 个实例。
     *   这样 3500 个粒子从 3500 次 draw call 压缩到 6 次。
     * @param {{mesh: THREE.InstancedMesh, index: number} | null} instanced
     */
    constructor(mesh, type, isDust = false, instanced = null) {
        this.mesh = mesh;
        this.type = type;
        this.isDust = isDust;
        this.instanced = instanced;

        this.posTree = new THREE.Vector3();
        this.posCake = new THREE.Vector3();
        this.posScatter = new THREE.Vector3();
        this.baseScale = mesh.scale.x;

        const speedMult = type === 'PHOTO' ? 0.3 : 2.0;
        this.spinSpeed = new THREE.Vector3(
            (Math.random() - 0.5) * speedMult,
            (Math.random() - 0.5) * speedMult,
            (Math.random() - 0.5) * speedMult
        );

        this.calculatePositions();
    }

    calculatePositions() {
        this.randomizeScatterPosition(this.isDust ? 12 : 8, this.isDust ? 20 : 12);

        if (this.type === 'PHOTO') {
            // 照片的树形 / 蛋糕位置由 photos.js 的 updatePhotoLayout() 统一排布
            this.posTree.set(0, 0, 0);
            this.posCake.set(0, 0, 0);
            return;
        }

        // 蛋糕形态的位置：一次算好存着，比心时直接插值过去
        const cake = randomCakePoint();
        this.posCake.set(cake.x, cake.y, cake.z);

        if (cake.digit) {
            // 数字蜡烛的点要单独存一份原始坐标，每帧按镜头偏航旋转
            this.isDigit = true;
            this.digitPoint = { x: cake.x, y: cake.y, z: cake.z };
        }

        const h = CONFIG.particles.treeHeight;
        let t = Math.pow(Math.random(), 0.8);
        const y = t * h - h / 2;

        const rMax = Math.max(CONFIG.particles.treeRadius * (1.0 - t), 0.5);
        const angle = t * 50 * Math.PI + Math.random() * Math.PI;
        const r = rMax * (0.8 + Math.random() * 0.4);

        this.posTree.set(Math.cos(angle) * r, y, Math.sin(angle) * r);
    }

    /** 在一个球壳里均匀取点，作为散开时的位置。 */
    randomizeScatterPosition(minR, spread) {
        const r = minR + Math.random() * spread;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        this.posScatter.set(
            r * Math.sin(phi) * Math.cos(theta),
            r * Math.sin(phi) * Math.sin(theta),
            r * Math.cos(phi)
        );
    }

    update(dt, mode, focusTargetMesh, focusWorld, yaw = 0) {
        const isFocused = mode === 'FOCUS' && this.mesh === focusTargetMesh;

        // 锁定形态时捏合看照片：场景必须留在锁定的形状里（蛋糕还是蛋糕、树还是树），
        // 只有被捏中的那张照片飞到镜头前。没锁定时保持老行为 —— 散成星云。
        const shapeMode = STATE.locked && mode === 'FOCUS' ? STATE.lockedMode || 'TREE' : mode;

        let target;
        if (isFocused) {
            // 把世界坐标换算回 mainGroup 的局部坐标，这样树怎么转照片都停在镜头前
            _invMatrix.copy(mainGroup.matrixWorld).invert();
            target = _tmpTarget
                .copy(focusWorld ?? _focusWorld)
                .applyMatrix4(_invMatrix);
        } else if (shapeMode === 'SCATTER') {
            target = this.posScatter;
        } else if (shapeMode === 'CAKE') {
            if (this.isDigit) {
                // 只绕 Y 轴转，数字永远正对镜头；否则蛋糕自转时数字会变成一条竖线
                const c = Math.cos(yaw);
                const s = Math.sin(yaw);
                const { x, y, z } = this.digitPoint;
                target = _tmpTarget.set(x * c + z * s, y, -x * s + z * c);
            } else {
                target = this.posCake;
            }
        } else {
            target = this.posTree;
        }

        this.mesh.position.lerp(target, damp(isFocused ? 5.0 : 2.0, dt));

        if (shapeMode === 'SCATTER') {
            this.mesh.rotation.x += this.spinSpeed.x * dt;
            this.mesh.rotation.y += this.spinSpeed.y * dt;
            this.mesh.rotation.z += this.spinSpeed.z * dt;
        } else if (shapeMode === 'CAKE') {
            // 蛋糕形态：照片照样正对镜头，装饰物极缓慢自转，保持「静止的蛋糕」的感觉
            if (this.type === 'PHOTO') {
                this.mesh.getWorldPosition(_tmpWorld);
                this.mesh.lookAt(camera.position.x, _tmpWorld.y, camera.position.z);
            } else {
                const k = damp(2.0, dt);
                this.mesh.rotation.x = THREE.MathUtils.lerp(this.mesh.rotation.x, 0, k);
                this.mesh.rotation.z = THREE.MathUtils.lerp(this.mesh.rotation.z, 0, k);
                this.mesh.rotation.y += 0.15 * dt;
            }
        } else if (shapeMode === 'TREE') {
            if (this.type === 'PHOTO') {
                // 只绕 Y 轴朝向镜头：照片永远正对观众，又始终保持竖直，不用等它转到正面
                this.mesh.getWorldPosition(_tmpWorld);
                this.mesh.lookAt(camera.position.x, _tmpWorld.y, camera.position.z);
            } else {
                const k = damp(1.0, dt);
                this.mesh.rotation.x = THREE.MathUtils.lerp(this.mesh.rotation.x, 0, k);
                this.mesh.rotation.z = THREE.MathUtils.lerp(this.mesh.rotation.z, 0, k);
                this.mesh.rotation.y += 0.5 * dt;
            }
        }

        if (isFocused) this.mesh.lookAt(camera.position);

        this.mesh.scale.lerp(_tmpScale.setScalar(this.targetScale(mode, isFocused)), damp(4, dt));

        if (this.instanced) {
            this.mesh.updateMatrix();
            this.instanced.mesh.setMatrixAt(this.instanced.index, this.mesh.matrix);
        }
    }

    targetScale(mode, isFocused) {
        if (this.isDust) {
            // 金尘只在散开时出现，聚成树时缩到 0 藏起来
            if (mode === 'TREE') return 0;
            return this.baseScale * (0.8 + 0.4 * Math.sin(clock.elapsedTime * 4 + this.mesh.id));
        }
        if (mode === 'SCATTER' && this.type === 'PHOTO') return this.baseScale * 2.5;
        // 蛋糕上挤满了装饰物，照片放大一点才看得清
        if (mode === 'CAKE' && this.type === 'PHOTO') return this.baseScale * 1.3;
        // 没有实体糕体时，靠把装饰物放大一点来填满轮廓，不然三层蛋糕会显得稀疏
        if (mode === 'CAKE' && !this.isDust) return this.baseScale * (this.isDigit ? 1.95 : 1.7);
        if (mode === 'FOCUS') return isFocused ? (STATE.locked ? 2.1 : 3.6) : this.baseScale * 0.8;
        return this.baseScale;
    }
}

/** 每帧更新全部粒子，最后统一提交实例矩阵。 */
export function updateParticles(dt, mode, focusTarget) {
    // 聚焦位置跟着相机走：无论从哪个角度捏合，照片都落在画面正中
    if (mode === 'FOCUS') {
        camera.getWorldDirection(_camDir);
        _focusWorld.copy(camera.position).addScaledVector(
            _camDir,
            STATE.locked ? FOCUS_DISTANCE_LOCKED : FOCUS_DISTANCE
        );
    }

    if (mode === 'CAKE') {
        _invMatrix.copy(mainGroup.matrixWorld).invert();
        _camLocal.copy(camera.position).applyMatrix4(_invMatrix);
        cakeYaw = Math.atan2(_camLocal.x, _camLocal.z);
    }

    for (const p of particleSystem) p.update(dt, mode, focusTarget, _focusWorld, cakeYaw);
    for (const m of instancedMeshes) m.instanceMatrix.needsUpdate = true;
}

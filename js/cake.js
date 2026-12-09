/**
 * 生日蛋糕形态：比心手势触发时，装饰物和照片一起拼成一座三层蛋糕。
 *
 * 这里只负责「给出一个随机点在蛋糕上的位置」，具体怎么飞过去、
 * 怎么和圣诞树形态互相切换，全都交给 particle.js 的插值逻辑 ——
 * 和树形/星云用的是同一套机制，所以切换是连续的，不会闪。
 */

const PLATE_Y = -12;
const PLATE_R = 9.7;

/** 三层蛋糕：半径 + 上下沿。数值沿用树的尺度（高 24、半径 8），切形态时大小观感一致。 */
const TIERS = [
    { r: 7.6, y0: -11.4, y1: -7.3 },
    { r: 5.3, y0: -7.3, y1: -4.1 },
    { r: 3.3, y0: -4.1, y1: -1.5 },
];

const CANDLE_COUNT = 5;
const CANDLE_RING = 1.9;
const CANDLE_Y0 = -1.5;
const CANDLE_TOP = 2.1;
const FLAME_TOP = 3.7;

const rand = (a, b) => a + Math.random() * (b - a);

/**
 * 按面积给各区域分配权重。侧面面积远大于顶面，
 * 所以大部分点是「贴在外壁上」，蛋糕才有体积感。
 */
const ZONES = [
    { name: 'PLATE', weight: 0.04 },
    { name: 'TIER1', weight: 0.23 },
    { name: 'TIER2', weight: 0.19 },
    { name: 'TIER3', weight: 0.14 },
    { name: 'RIM', weight: 0.22 },
    { name: 'CANDLE', weight: 0.08 },
    { name: 'FLAME', weight: 0.11 },
    { name: 'SPRINKLE', weight: 0.08 },
];

function pickZone() {
    let r = Math.random();
    for (const zone of ZONES) {
        if ((r -= zone.weight) < 0) return zone.name;
    }
    return 'TIER1';
}

/** 外壁上的一个点：半径贴住，高度随机。 */
function onSide(tier, bulge = 0.11) {
    const angle = Math.random() * Math.PI * 2;
    const r = tier.r + rand(-bulge, bulge);
    const y = rand(tier.y0, tier.y1);
    return { x: Math.cos(angle) * r, y, z: Math.sin(angle) * r };
}

/** 顶面（露出来的环形区域）上的一个点。 */
function onTop(tier, innerR) {
    const angle = Math.random() * Math.PI * 2;
    const r = Math.sqrt(rand((Math.max(innerR, 0.2) / tier.r) ** 2, 1)) * tier.r;
    return { x: Math.cos(angle) * r, y: tier.y1 + rand(-0.08, 0.12), z: Math.sin(angle) * r };
}

/** 每层顶沿的一圈「奶油边」：粒子排得紧、半径略外扩，这样三层蛋糕的台阶才看得清。 */
function rimPoint() {
    const tier = TIERS[Math.floor(Math.random() * TIERS.length)];
    const angle = Math.random() * Math.PI * 2;
    const r = tier.r * 1.02;
    return {
        x: Math.cos(angle) * r,
        y: tier.y1 + rand(-0.02, 0.05),
        z: Math.sin(angle) * r,
    };
}

function candlePoint() {
    const index = Math.floor(Math.random() * CANDLE_COUNT);
    const angle = (index / CANDLE_COUNT) * Math.PI * 2 + 0.4;
    const r = CANDLE_RING + rand(-0.02, 0.02);
    return {
        x: Math.cos(angle) * r,
        y: rand(CANDLE_Y0, CANDLE_TOP),
        z: Math.sin(angle) * r,
    };
}

/** 蜡烛顶端的小火苗：越往上越散，像被风吹了一下。 */
export function flameTip(index) {
    const angle = (index / CANDLE_COUNT) * Math.PI * 2 + 0.4;
    return { x: Math.cos(angle) * CANDLE_RING, z: Math.sin(angle) * CANDLE_RING };
}

function flamePoint() {
    const index = Math.floor(Math.random() * CANDLE_COUNT);
    const angle = (index / CANDLE_COUNT) * Math.PI * 2 + 0.4;
    const reach = Math.random() ** 1.6;
    return {
        x: Math.cos(angle) * CANDLE_RING + rand(-0.09, 0.09),
        y: CANDLE_TOP + reach * (FLAME_TOP - CANDLE_TOP),
        z: Math.sin(angle) * CANDLE_RING + rand(-0.09, 0.09),
    };
}

/** 撒在台面上的糖粒：随机贴在外壁或顶面上，位置更松散一点。 */
function sprinklePoint() {
    const tier = TIERS[Math.floor(Math.random() * TIERS.length)];
    const index = TIERS.indexOf(tier);
    const inner = index < TIERS.length - 1 ? TIERS[index + 1].r : 0;
    return Math.random() < 0.65 ? onSide(tier, 0.4) : onTop(tier, inner);
}

/** 生日蛋糕上的随机一点。 */
export function randomCakePoint() {
    switch (pickZone()) {
        case 'PLATE': {
            // 只铺最外沿一圈：没有糕体时，这圈底边是「蛋糕托」的唯一线索
            const angle = Math.random() * Math.PI * 2;
            const r = PLATE_R + rand(-0.35, 0.1);
            return {
                x: Math.cos(angle) * r,
                y: PLATE_Y + rand(-0.08, 0.06),
                z: Math.sin(angle) * r,
            };
        }
        case 'TIER1':
            return Math.random() < 0.72 ? onSide(TIERS[0]) : onTop(TIERS[0], TIERS[1].r + 0.2);
        case 'TIER2':
            return Math.random() < 0.72 ? onSide(TIERS[1]) : onTop(TIERS[1], TIERS[2].r + 0.2);
        case 'TIER3':
            return Math.random() < 0.80 ? onSide(TIERS[2]) : onTop(TIERS[2], 0);
        case 'RIM':
            return rimPoint();
        case 'CANDLE':
            return candlePoint();
        case 'FLAME':
            return flamePoint();
        default:
            return sprinklePoint();
    }
}

/**
 * 照片在蛋糕上的位置：沿外圈螺旋往上摆一圈，
 * 像贴在蛋糕侧壁上的照片装饰，又不会互相挡住。
 */
export function cakePhotoAnchor(index, total) {
    // 照片不贴在糕体上，而是绕着蛋糕外圈均匀悬停一圈 ——
    // 像一圈漂浮的相框，从任何角度看都不会被蛋糕挡住
    const count = Math.max(total, 1);
    const angle = (index / count) * Math.PI * 2;
    const radius = 11.6;
    const y = -6.2 + ((index % 2 === 0) ? 0.9 : -0.6);
    return { x: Math.cos(angle) * radius, y, z: Math.sin(angle) * radius };
}

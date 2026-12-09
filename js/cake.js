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
const CANDLE_TOP = 1.7;
const FLAME_TOP = 3.1;

const rand = (a, b) => a + Math.random() * (b - a);

/**
 * 按面积给各区域分配权重。侧面面积远大于顶面，
 * 所以大部分点是「贴在外壁上」，蛋糕才有体积感。
 */
const ZONES = [
    { name: 'PLATE', weight: 0.04 },
    { name: 'TIER1', weight: 0.26 },
    { name: 'TIER2', weight: 0.19 },
    { name: 'TIER3', weight: 0.15 },
    { name: 'RIM', weight: 0.12 },
    { name: 'CANDLE', weight: 0.02 },
    { name: 'FLAME', weight: 0.09 },
    { name: 'SPRINKLE', weight: 0.07 },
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
    const r = tier.r * 1.03;
    return {
        x: Math.cos(angle) * r,
        y: tier.y1 + rand(-0.06, 0.1),
        z: Math.sin(angle) * r,
    };
}

function candlePoint() {
    const index = Math.floor(Math.random() * CANDLE_COUNT);
    const angle = (index / CANDLE_COUNT) * Math.PI * 2 + 0.4;
    const r = CANDLE_RING + rand(-0.03, 0.03);
    return {
        x: Math.cos(angle) * r,
        y: rand(CANDLE_Y0, CANDLE_TOP),
        z: Math.sin(angle) * r,
    };
}

function flamePoint() {
    const index = Math.floor(Math.random() * CANDLE_COUNT);
    const angle = (index / CANDLE_COUNT) * Math.PI * 2 + 0.4;
    const reach = Math.random() ** 1.6;
    return {
        x: Math.cos(angle) * CANDLE_RING + rand(-0.05, 0.05),
        y: CANDLE_TOP + reach * (FLAME_TOP - CANDLE_TOP),
        z: Math.sin(angle) * CANDLE_RING + rand(-0.05, 0.05),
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
        case 'PLATE':
            return {
                x: Math.cos(Math.random() * Math.PI * 2) * Math.sqrt(Math.random()) * PLATE_R,
                y: PLATE_Y + rand(-0.1, 0.05),
                z: Math.sin(Math.random() * Math.PI * 2) * Math.sqrt(Math.random()) * PLATE_R,
            };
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
    const span = total > 1 ? index / (total - 1) : 0;
    const angle = span * Math.PI * 1.75 + 0.5;
    const y = -10.4 + span * 9.4;   // 从最底层的下沿一路摆到顶层

    // 半径跟着所在那层的柱体走，照片才是「贴在蛋糕壁上」而不是悬空
    const radius = y < TIERS[1].y0 ? TIERS[0].r + 0.75
        : y < TIERS[2].y0 ? TIERS[1].r + 0.75
        : TIERS[2].r + 0.75;

    return { x: Math.cos(angle) * radius, y, z: Math.sin(angle) * radius };
}

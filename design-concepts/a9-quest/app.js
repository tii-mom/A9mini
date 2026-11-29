'use strict';
/* =====================================================================
   A9 · 财富大冒险 — 重构交互预览（纯前端本地模拟，零真实资金 / 零网络请求）
   业务口径对齐 v17.0 涨价解锁 + v17.1 宝箱直发：
   - 24H 锁仓（前 6H 头矿 5% 止损，之后 10%）→ 封盘 → 12H 冲价（12 根 1H K 线 ≥ 8 根达标通关）
   - 通关：奖池按份均分（1 A9 = 1 份，单人 ≤ 本金 5×），本金 100% + 奖励 20% 秒提，80% 14 天逐秒解锁，可 3 折急提
   - 未通关：头矿退 95% / 普通退 90%，奖池向上取整一半销毁、一半滚存下一关
   - 宝箱商城 6 档：保底 + 随机加赠（75% / 20% / 5% 三段区间）合并一笔直发钱包
   ===================================================================== */

/* ========== 常量 ========== */
const H = 3600, D = 86400;
const SPEC = {
  minStake: 100, cap: 5, lock: 24 * H, early: 6 * H, push: 12 * H, need: 8, total: 12,
  imm: 0.2, vest: 14 * D, failEarly: 0.05, failLate: 0.10, exitBurn: 0.15, cashout: 0.30,
  baseReward: 700000000, teamRound: 120000000, stakeGas: 0.30, claimGas: 0.22, dualGas: 0.34,
  chestFee: 0.06, targetMul: 1.45,
};
const CHESTS = [
  { id: 'bronze', name: '青铜宝箱', price: 0.99, base: 1500, max: 2500 },
  { id: 'silver', name: '白银宝箱', price: 4.99, base: 8000, max: 12000 },
  { id: 'gold', name: '黄金宝箱', price: 9.99, base: 17500, max: 25000 },
  { id: 'platinum', name: '白金宝箱', price: 19.99, base: 37000, max: 50000 },
  { id: 'diamond', name: '钻石宝箱', price: 99.99, base: 195000, max: 250000 },
  { id: 'legendary', name: '传说宝箱', price: 500, base: 1025000, max: 1300000 },
];
const ODDS = [
  { key: 'normal', name: '基础区间', w: 75, lo: 0, hi: 0.15 },
  { key: 'lucky', name: '高区加赠', w: 20, lo: 0.15, hi: 0.45 },
  { key: 'jackpot', name: '手气爆棚', w: 5, lo: 0.45, hi: 1 },
];
const EV_RATIO = ODDS.reduce((s, o) => s + (o.w / 100) * (o.lo + o.hi) / 2, 0); // 0.1525
const FREE = [
  { id: 'bronze', name: '青铜新手箱', reward: 200, assists: 0, vol: 0, tg: 0 },
  { id: 'silver', name: '白银双人箱', reward: 1000, assists: 2, vol: 0, tg: 0 },
  { id: 'gold', name: '黄金小队长箱', reward: 8000, assists: 10, vol: 30, tg: 0 },
  { id: 'platinum', name: '白金社区长箱', reward: 40000, assists: 60, vol: 300, tg: 50 },
  { id: 'diamond', name: '钻石大群主箱', reward: 200000, assists: 300, vol: 2000, tg: 200 },
];
const TIER = {
  bronze: { body: '#D0813F', dark: '#8E4E1F', trim: '#F6C08A', soft: 'rgba(208,129,63,.22)', glow: '#3B1D0A' },
  silver: { body: '#B4BECB', dark: '#6C7889', trim: '#F2F5F9', soft: 'rgba(150,165,185,.25)', glow: '#1E2530' },
  gold: { body: '#FFC21A', dark: '#C08200', trim: '#FFF1B3', soft: 'rgba(255,194,26,.28)', glow: '#3D2A00' },
  platinum: { body: '#6FD0C4', dark: '#2F877D', trim: '#E2FFFB', soft: 'rgba(111,208,196,.26)', glow: '#0B2E2A' },
  diamond: { body: '#3AA6FF', dark: '#155EBA', trim: '#D3EDFF', soft: 'rgba(58,166,255,.25)', glow: '#0A2140' },
  legendary: { body: '#E60012', dark: '#850009', trim: '#FFD44D', soft: 'rgba(230,0,18,.22)', glow: '#4A0B14' },
};
const SCENES = [
  ['fresh', '新用户 · 未连接钱包', '头矿期 T+2H'],
  ['early', '头矿期 · 未持仓', 'T+2H15M'],
  ['lock', '普通锁仓期 · 已持仓', 'T+15H40M'],
  ['pushUp', '冲价中 · 顺风', '5 达标 / 2 失误'],
  ['pushDown', '冲价中 · 逆风', '3 达标 / 4 失误'],
  ['clutch', '决胜最后 1 根', '7 达标 / 4 失误'],
  ['win', '通关结算', '9 / 12'],
  ['lose', '未通关结算', '5 / 12'],
];

/* ========== 工具 ========== */
const $ = (s, r = document) => r.querySelector(s);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const fmt = (n, d = 0) => (Number.isFinite(n) ? n : 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const int = (n) => fmt(Math.floor((Number(n) || 0) + 1e-7));
const pad = (n) => String(n).padStart(2, '0');
const hms = (s) => { s = Math.max(0, Math.floor(s)); return `${pad(Math.floor(s / H))}:${pad(Math.floor((s % H) / 60))}:${pad(s % 60)}`; };
const dhms = (s) => { s = Math.max(0, Math.floor(s)); const d = Math.floor(s / D); return d > 0 ? `${d} 天 ${hms(s % D)}` : hms(s); };
const usd = (p) => '$' + (Number(p) || 0).toFixed(6);
const pct = (v, d = 1) => (v >= 0 ? '+' : '') + (v * 100).toFixed(d) + '%';
const gauss = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const rnd = (a, b) => a + Math.random() * (b - a);

/* ========== 图标（线性 SVG，零 Emoji） ========== */
const P = {
  flag: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
  vault: '<rect x="3" y="4.5" width="18" height="15" rx="3.5"/><circle cx="12" cy="12" r="3.4"/><path d="M12 8.6V7.4M15.4 12h1.2M7 19.5V21M17 19.5V21"/>',
  chest: '<path d="M4 11h16v8a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z"/><path d="M4 11a8 6 0 0 1 16 0"/><path d="M10 11v3h4v-3"/>',
  team: '<circle cx="9" cy="8" r="3.3"/><path d="M3 20a6 6 0 0 1 12 0"/><circle cx="17.2" cy="9" r="2.6"/><path d="M15.8 14.3A5 5 0 0 1 21 19.5"/>',
  wallet: '<rect x="3" y="6" width="18" height="14" rx="3.5"/><path d="M3 10.5h18"/><circle cx="16.5" cy="15.2" r="1.2" fill="currentColor"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.6v.4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  bolt: '<path d="M13 3L5 14h6l-1 7 8-11h-6z"/>',
  flame: '<path d="M12 21c-3.9 0-6.5-2.6-6.5-6 0-3.6 3-5.4 3.5-9 2.5 1.5 3.5 4 3.5 4s1-1.5 1-3c2.5 2 4.5 4.6 4.5 8 0 3.4-2.6 6-6 6z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  unlock: '<rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 7.6-1.8"/>',
  arrowR: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  chevR: '<path d="M9 6l6 6-6 6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  share: '<path d="M12 3v12M7 8l5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  sound: '<path d="M4 10v4h4l5 4V6L8 10z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 21h8M9.5 17h5"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-4.5"/>',
  chart: '<path d="M4 19h16"/><path d="M6 15l4-4 3 3 5-6"/>',
  exit: '<path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4"/><path d="M10 16l-4-4 4-4M6 12h10"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5V5.5M9 8h6"/>',
  gift: '<rect x="3" y="8" width="18" height="5" rx="1.5"/><path d="M5 13v7h14v-7M12 8v12M12 8c-2-4-6-4-6-1.5S9.5 8 12 8zM12 8c2-4 6-4 6-1.5S14.5 8 12 8z"/>',
  dice: '<rect x="4" y="4" width="16" height="16" rx="4"/><circle cx="9" cy="9" r="1.2" fill="currentColor"/><circle cx="15" cy="15" r="1.2" fill="currentColor"/><circle cx="15" cy="9" r="1.2" fill="currentColor"/><circle cx="9" cy="15" r="1.2" fill="currentColor"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  burn: '<path d="M12 21c-3.9 0-6.5-2.6-6.5-6 0-3.6 3-5.4 3.5-9 2.5 1.5 3.5 4 3.5 4s1-1.5 1-3c2.5 2 4.5 4.6 4.5 8 0 3.4-2.6 6-6 6z"/><path d="M12 21c-1.6 0-2.6-1-2.6-2.5 0-1.6 1.4-2.4 1.6-4 1.2.8 3.6 2 3.6 4 0 1.5-1 2.5-2.6 2.5z"/>',
  rocket: '<path d="M12 15l-3-3c1-4 4-8 10-9-1 6-5 9-9 10z"/><path d="M9 12l-4 1 2-4h4M12 15l-1 4 4-2v-4"/><circle cx="15" cy="9" r="1.3"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
};
function ico(name, size = 20, sw = 2) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;
}
function coinA9(size = 22) {
  return `<svg class="coin" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#E60012"/><circle cx="12" cy="12" r="8.6" fill="none" stroke="#fff" stroke-opacity=".35"/><text x="12" y="15.4" text-anchor="middle" font-size="8.6" font-weight="800" fill="#fff" font-family="Rubik,system-ui">A9</text></svg>`;
}
function coinGram(size = 22) {
  return `<svg class="coin" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#0A9BE0"/><path d="M7.2 8.2h9.6L12 17z" fill="none" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 8.2V17" stroke="#fff" stroke-width="1.8"/></svg>`;
}
let chestUid = 0;
function chestSVG(tier, w = 120) {
  const c = TIER[tier] || TIER.gold, id = 'cl' + (++chestUid);
  const gem = tier === 'legendary' || tier === 'diamond'
    ? `<path d="M60 44l4 4-4 5-4-5z" fill="${tier === 'legendary' ? '#FFD44D' : '#fff'}"/>` : '';
  return `<svg class="chest-svg" viewBox="0 0 120 112" width="${w}" height="${Math.round(w * 112 / 120)}" aria-hidden="true">
    <defs><clipPath id="${id}"><path d="M14 52V38a46 26 0 0 1 92 0v14z"/></clipPath></defs>
    <ellipse cx="60" cy="104" rx="44" ry="6" fill="rgba(0,0,0,.18)"/>
    <g class="glow"><ellipse cx="60" cy="50" rx="40" ry="9" fill="#FFF3B0"/><ellipse cx="60" cy="50" rx="26" ry="5" fill="#fff"/></g>
    <rect x="14" y="52" width="92" height="48" rx="10" fill="${c.dark}"/>
    <rect x="14" y="50" width="92" height="44" rx="10" fill="${c.body}"/>
    <rect x="14" y="50" width="92" height="8" fill="${c.dark}" opacity=".35"/>
    <rect x="26" y="50" width="10" height="44" fill="${c.trim}" opacity=".92"/>
    <rect x="84" y="50" width="10" height="44" fill="${c.trim}" opacity=".92"/>
    <g class="lid">
      <path d="M14 52V38a46 26 0 0 1 92 0v14z" fill="${c.body}"/>
      <g clip-path="url(#${id})"><rect x="26" y="8" width="10" height="46" fill="${c.trim}" opacity=".92"/><rect x="84" y="8" width="10" height="46" fill="${c.trim}" opacity=".92"/><rect x="14" y="46" width="92" height="6" fill="${c.dark}" opacity=".45"/></g>
      <path d="M24 32q16-14 36-15" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="4" stroke-linecap="round"/>
    </g>
    <rect x="50" y="42" width="20" height="23" rx="5.5" fill="${c.trim}" stroke="${c.dark}" stroke-width="2.5"/>
    ${gem || `<circle cx="60" cy="51" r="3" fill="${c.dark}"/><rect x="58.5" y="52" width="3" height="6.5" rx="1.5" fill="${c.dark}"/>`}
  </svg>`;
}

/* ========== 音效（8-bit 风格提示音） ========== */
let AC = null;
function tone(f, d = 0.06, type = 'square', v = 0.035, when = 0) {
  if (!S || !S.sound) return;
  try {
    AC = AC || new (window.AudioContext || window.webkitAudioContext)();
    const t0 = AC.currentTime + when, o = AC.createOscillator(), g = AC.createGain();
    o.type = type; o.frequency.value = f;
    g.gain.setValueAtTime(v, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
    o.connect(g).connect(AC.destination); o.start(t0); o.stop(t0 + d + 0.02);
  } catch (e) { /* 静默 */ }
}
const SFX = {
  tap() { tone(1320, 0.03, 'square', 0.018); },
  ok() { [880, 1175, 1568].forEach((f, i) => tone(f, 0.09, 'square', 0.03, i * 0.07)); },
  coin() { tone(988, 0.07, 'square', 0.035); tone(1319, 0.28, 'square', 0.035, 0.07); },
  open() { [523, 659, 784, 1047, 1319, 1568].forEach((f, i) => tone(f, 0.12, 'triangle', 0.06, i * 0.06)); },
  err() { tone(196, 0.14, 'sawtooth', 0.03); },
  win() { [784, 988, 1175, 1568, 1319, 1568].forEach((f, i) => tone(f, 0.12, 'square', 0.035, i * 0.09)); },
  lose() { [523, 466, 415, 349].forEach((f, i) => tone(f, 0.18, 'triangle', 0.05, i * 0.14)); },
};
const buzz = (ms = 8) => { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) { /* 忽略 */ } };

/* ========== 状态 ========== */
let S = null;
const nowSec = () => Math.floor(Date.now() / 1000);

function makeRound(id, start, base, budget, carryIn) {
  return {
    id, start, base, target: base * SPEC.targetMul, budget, carryIn,
    othersFinal: Math.round(rnd(360e6, 460e6) / 1000) * 1000,
    stakersFinal: Math.round(rnd(9000, 12500)),
    candles: Array(12).fill(null), price: base * 1.01, hist: [], lastSample: start,
    nudge: 1, bias: 1, status: 'active', passed: 0, settledAt: null, nextOpenAt: null,
  };
}

function baseState(prev) {
  const now = nowSec();
  return {
    now, speed: 1, tab: prev ? prev.tab : 'stage',
    theme: prev ? prev.theme : (localStorage.getItem('a9q_theme') || 'light'),
    sound: prev ? prev.sound : true,
    wallet: { connected: true, name: 'Tonkeeper', addr: 'UQB7…k9F2', a9: 125000, gram: 48.6 },
    proto: {
      poolRemaining: 7e9 - 3 * SPEC.baseReward, carry: 0, burned: 489326500, success: 1,
      rounds: [
        { id: 2, status: 'fail', passed: 6, total: 212400000, budget: 700000000 },
        { id: 1, status: 'success', passed: 9, total: 160000000, budget: 700000000, dist: 700000000 },
      ],
    },
    round: null,
    my: { early: 0, late: 0, exited: false },
    tickets: [
      { round: 2, status: 'fail', passed: 6, principal: 10000, refund: 9000, settledAt: now - 3 * D },
      { round: 1, status: 'success', passed: 9, principal: 20000, reward: 87500, settledAt: now - 5.2 * D, immDone: true, linClaimed: 70000 * 3 / 14, cashed: false, burned: 0, paid: 20000 + 17500 + 70000 * 3 / 14 },
    ],
    predict: null,
    free: { claimed: {}, assists: 7, volume: 18.4, tg: 0 },
    team: {
      name: '红帽小队', code: 'R7F3K9', chestRebate: 1680, stakeRebate: 9600,
      friends: [
        { n: '阿杰', s: '第 1 关通关 · 奖励 40,000 A9', r: 3200, c: '#FF7A45' },
        { n: '老周', s: '第 1 关通关 · 奖励 80,000 A9', r: 6400, c: '#0A9BE0' },
        { n: 'Kira', s: '购黄金宝箱 · 19,000 A9', r: 1140, c: '#7A4DFF' },
        { n: 'Mia', s: '购白银宝箱 · 9,000 A9', r: 540, c: '#12A150' },
        { n: '小鹿', s: '已助力 · 尚未入金', r: 0, c: '#FFB400' },
        { n: 'Leo', s: '已助力 · 尚未入金', r: 0, c: '#E60012' },
      ],
    },
    buckets: [
      { k: '商城直推返佣 / 加赠', cap: 48000000, used: 21436800 },
      { k: '免费任务宝箱', cap: 100000000, used: 18204000 },
      { k: '预言擂台', cap: 100000000, used: 6120500 },
      { k: '下轮预热', cap: 52000000, used: 9870000 },
      { k: '好友通关返佣 8%', cap: 200000000, used: 12960000 },
      { k: '每关空投', cap: 50000000, used: 200000 },
    ],
    opened: [],
    feed: [],
    feedVer: 0,
  };
}

/* ---------- 价格模拟 ---------- */
function stepPrice(p, anchor, dt) {
  const k = Math.min(1, 0.9 * dt / H), sig = 0.026 * Math.sqrt(dt / H);
  return Math.exp(Math.log(p) + k * (Math.log(anchor) - Math.log(p)) + sig * gauss());
}
function rt(r = S.round) {
  return { start: r.start, earlyEnd: r.start + SPEC.early, close: r.start + SPEC.lock, end: r.start + SPEC.lock + SPEC.push };
}
function phase(r = S.round, t = S.now) {
  if (r.status !== 'active') return 'settled';
  const T = rt(r);
  if (t < T.earlyEnd) return 'early';
  if (t < T.close) return 'lock';
  return 'push';
}
function liveAnchor(r, t) {
  const T = rt(r);
  if (t < T.close) return r.base * (1.02 + 0.30 * clamp((t - r.start) / SPEC.lock)) * r.nudge;
  return r.target * r.bias * r.nudge;
}
/** 场景快进：按 10 分钟步长合成价格路径，并按计划强制 K 线达标 / 失误 */
function synth(r, upto, plan) {
  const T = rt(r);
  let p = r.base * 1.01, t = r.start;
  r.hist = [[t, p]]; r.candles = Array(12).fill(null);
  while (t + 600 <= upto) {
    t += 600;
    let anchor;
    if (t <= T.close) anchor = r.base * (1.02 + 0.30 * clamp((t - r.start) / SPEC.lock));
    else {
      const i = Math.min(11, Math.floor((t - T.close - 1) / H)), pl = plan[i];
      anchor = pl == null ? r.target * r.bias : r.target * (pl ? 1.06 : 0.94);
    }
    p = stepPrice(p, anchor, 600);
    if (t > T.close && (t - T.close) % H === 0) {
      const i = (t - T.close) / H - 1;
      if (i < 12) {
        const pl = plan[i];
        if (pl != null) p = pl ? Math.max(p, r.target * rnd(1.004, 1.03)) : Math.min(p, r.target * rnd(0.97, 0.996));
        r.candles[i] = { close: p, pass: p >= r.target };
      }
    }
    r.hist.push([t, p]);
  }
  r.price = p; r.lastSample = t;
}

/* ---------- 锁仓与估算 ---------- */
const curve = (p) => 0.06 + 0.94 * (1 - Math.pow(1 - clamp(p), 1.8));
function othersAt(r, t) { return Math.round(r.othersFinal * curve((Math.min(t, rt(r).close) - r.start) / SPEC.lock)); }
function stakersAt(r, t) { return Math.round(r.stakersFinal * curve((Math.min(t, rt(r).close) - r.start) / SPEC.lock)); }
const myTotal = () => S.my.early + S.my.late;
const totalStake = () => othersAt(S.round, S.now) + myTotal();
function estMult(extra = 0) {
  const tot = totalStake() + extra;
  return tot > 0 ? Math.min(S.round.budget / tot, SPEC.cap) : SPEC.cap;
}
const passedCount = (r = S.round) => r.candles.filter((c) => c && c.pass).length;
const failedCount = (r = S.round) => r.candles.filter((c) => c && !c.pass).length;
const doneCount = (r = S.round) => r.candles.filter(Boolean).length;

/* ---------- 金库 ---------- */
const tLocked = (t) => t.reward * (1 - SPEC.imm);
const tUnlocked = (t) => tLocked(t) * clamp((S.now - t.settledAt) / SPEC.vest);
function tClaimable(t) {
  if (t.status !== 'success' || t.cashed) return 0;
  return (t.immDone ? 0 : t.principal + t.reward * SPEC.imm) + Math.max(0, tUnlocked(t) - t.linClaimed);
}
const tPending = (t) => (t.status !== 'success' || t.cashed ? 0 : Math.max(0, tLocked(t) - tUnlocked(t)));
const activeTix = () => S.tickets.filter((t) => t.status === 'success' && !t.cashed);
const vaultClaimable = () => activeTix().reduce((s, t) => s + tClaimable(t), 0);
const vaultPending = () => activeTix().reduce((s, t) => s + tPending(t), 0);
const vaultRate = () => activeTix().reduce((s, t) => s + (S.now < t.settledAt + SPEC.vest ? tLocked(t) / SPEC.vest : 0), 0);
const vaultPaid = () => S.tickets.reduce((s, t) => s + (t.paid || 0), 0);
const vaultBurned = () => S.tickets.reduce((s, t) => s + (t.burned || 0), 0);

/* ========== 场景 ========== */
function loadScene(name) {
  const prev = S;
  S = baseState(prev);
  const now = S.now;
  let offset = 2 * H + 15 * 60, plan = [], mine = { early: 0, late: 0 }, bias = 1;
  switch (name) {
    case 'fresh': S.wallet.connected = false; break;
    case 'early': break;
    case 'lock': offset = 15 * H + 40 * 60; mine = { early: 20000, late: 0 }; break;
    case 'pushUp': offset = SPEC.lock + 7 * H + 24 * 60; plan = [1, 1, 0, 1, 1, 1, 0]; mine = { early: 20000, late: 5000 }; bias = 1.05; break;
    case 'pushDown': offset = SPEC.lock + 7 * H + 24 * 60; plan = [0, 1, 0, 0, 1, 0, 1]; mine = { early: 20000, late: 5000 }; bias = 0.985; break;
    case 'clutch': offset = SPEC.lock + 11 * H + 38 * 60; plan = [1, 0, 1, 1, 0, 1, 0, 1, 0, 1, 1]; mine = { early: 20000, late: 5000 }; bias = 1; break;
    case 'win': offset = SPEC.lock + SPEC.push + 2; plan = [1, 1, 0, 1, 1, 1, 0, 1, 1, 0, 1, 1]; mine = { early: 20000, late: 5000 }; break;
    case 'lose': offset = SPEC.lock + SPEC.push + 2; plan = [0, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1, 0]; mine = { early: 20000, late: 5000 }; break;
    default: break;
  }
  const start = now - offset;
  const r = makeRound(3, start, 0.004120, SPEC.baseReward + 350000000, 350000000);
  r.bias = bias;
  S.round = r;
  synth(r, now, plan);
  S.my = { early: mine.early, late: mine.late, exited: false };
  if (mine.early + mine.late > 0) S.wallet.a9 -= mine.early + mine.late;
  if (['pushUp', 'clutch'].includes(name)) S.predict = { pick: 'yes', stake: 500, mult: 1.62 };
  S.scene = name;
  for (let i = 0; i < 4; i++) S.feed.push(genFeed());
  document.documentElement.dataset.theme = S.theme;
  closeAllLayers();
  render(true);
  renderConsole();
  checkSettle();
}

/* ========== 模拟主循环 ========== */
function advance(dt) {
  while (dt > 0) { const d = Math.min(dt, 300); simStep(d); dt -= d; }
}
function simStep(d) {
  S.now += d;
  const r = S.round;
  if (r.status === 'active') {
    const T = rt(r);
    r.price = stepPrice(r.price, liveAnchor(r, S.now), d);
    if (S.now >= T.close) {
      const idx = Math.min(12, Math.floor((S.now - T.close) / H));
      for (let i = 0; i < idx; i++) {
        if (!r.candles[i]) r.candles[i] = { close: r.price, pass: r.price >= r.target };
      }
    }
    if (S.now - r.lastSample >= 600) { r.hist.push([Math.min(S.now, T.end), r.price]); r.lastSample = S.now; }
    if (S.now >= T.end) settle();
  } else if (r.nextOpenAt && S.now >= r.nextOpenAt) {
    openNextRound();
  }
}
function checkSettle() {
  const r = S.round;
  if (r.status === 'active' && S.now >= rt(r).end) settle();
}

function settle() {
  const r = S.round, T = rt(r);
  for (let i = 0; i < 12; i++) if (!r.candles[i]) r.candles[i] = { close: r.price, pass: r.price >= r.target };
  const passed = passedCount(r);
  r.passed = passed;
  const othersTot = othersAt(r, T.close), othersEarly = othersAt(r, T.earlyEnd);
  const mine = myTotal(), tot = othersTot + mine;
  const res = { id: r.id, passed, total: tot, budget: r.budget };
  if (passed >= SPEC.need) {
    const dist = Math.min(r.budget, tot * SPEC.cap);
    S.proto.carry += r.budget - dist; S.proto.success += 1;
    r.status = 'success'; res.status = 'success'; res.dist = dist; res.carryNext = r.budget - dist;
    if (mine > 0) {
      const reward = dist * mine / tot;
      S.tickets.unshift({ round: r.id, status: 'success', passed, principal: mine, reward, settledAt: T.end, immDone: false, linClaimed: 0, cashed: false, burned: 0, paid: 0 });
      res.myReward = reward; res.myPrincipal = mine;
    }
  } else {
    const rewardBurn = Math.ceil(r.budget / 2);
    S.proto.carry += r.budget - rewardBurn;
    const othersLate = othersTot - othersEarly;
    const stakeBurn = othersEarly * SPEC.failEarly + othersLate * SPEC.failLate + S.my.early * SPEC.failEarly + S.my.late * SPEC.failLate;
    const burn = rewardBurn + stakeBurn + SPEC.teamRound;
    S.proto.burned += burn;
    r.status = 'fail'; res.status = 'fail'; res.burned = burn; res.carryNext = r.budget - rewardBurn;
    if (mine > 0) {
      const refund = S.my.early * (1 - SPEC.failEarly) + S.my.late * (1 - SPEC.failLate);
      S.wallet.a9 += refund;
      S.tickets.unshift({ round: r.id, status: 'fail', passed, principal: mine, refund, settledAt: T.end });
      res.myRefund = refund; res.myLoss = mine - refund;
    }
  }
  if (S.predict) {
    const ok = (S.predict.pick === 'yes') === (r.status === 'success');
    res.predict = { ok, win: ok ? Math.round(S.predict.stake * S.predict.mult) : 0 };
    if (ok) S.wallet.a9 += res.predict.win;
  }
  r.settledAt = T.end;
  r.nextOpenAt = T.end + 45 * 60;
  S.proto.rounds.unshift(res);
  render();
  showResult(res);
}

function openNextRound() {
  const prev = S.round, T = rt(prev);
  const tw = prev.hist.filter((h) => h[0] >= T.end - 24 * H);
  const base = tw.length ? tw.reduce((s, h) => s + h[1], 0) / tw.length : prev.price;
  const baseReward = Math.min(SPEC.baseReward, S.proto.poolRemaining);
  S.proto.poolRemaining -= baseReward;
  const carryIn = S.proto.carry;
  S.proto.carry = 0;
  const r = makeRound(prev.id + 1, prev.nextOpenAt, base, baseReward + carryIn, carryIn);
  r.price = prev.price; r.hist = [[r.start, r.price]];
  S.round = r;
  S.my = { early: 0, late: 0, exited: false };
  S.predict = null;
  render();
  toast(`第 ${r.id} 关已开启 · 头矿 6H 窗口开放`, 'ok');
  SFX.ok();
}

/* ========== 绑定（每帧刷新的动态文本） ========== */
const B = {
  topPhase() {
    const r = S.round, ph = phase();
    const m = { early: '头矿进行中', lock: '锁仓进行中', push: '封盘冲价中', settled: r.status === 'success' ? '已通关' : '未通关 · 已止损' };
    return `第 ${r.id} 关 · ${m[ph]}`;
  },
  balA9: () => int(S.wallet.a9),
  balGram: () => fmt(S.wallet.gram, 2),
  heroCount() {
    const r = S.round, T = rt(r), ph = phase();
    if (ph === 'early') return hms(T.earlyEnd - S.now);
    if (ph === 'lock') return hms(T.close - S.now);
    if (ph === 'push') return hms(T.end - S.now);
    return hms((r.nextOpenAt || S.now) - S.now);
  },
  closeLeft: () => hms(rt().close - S.now),
  earlyLeft: () => hms(rt().earlyEnd - S.now),
  price: () => usd(S.round.price),
  priceDelta: () => pct(S.round.price / S.round.base - 1) + ' 较基准',
  targetGap() {
    const r = S.round;
    return r.price >= r.target ? `已高于目标 ${pct(r.price / r.target - 1)}` : `距目标还差 ${pct(r.target / r.price - 1)}`;
  },
  flagStatus() {
    const r = S.round, ph = phase(), p = passedCount(), f = failedCount();
    if (ph === 'early' || ph === 'lock') return '封盘后进入 12H 冲价：每根 1H K 线收盘 ≥ 目标价记 1 面旗，拿下 8 面即通关';
    if (ph === 'settled') return r.status === 'success' ? `最终 ${p} / 12 · 本关通关` : `最终 ${p} / 12 · 未通关，已按止损退本`;
    if (p >= SPEC.need) return `已拿下 ${p} 面旗 · 本关锁定通关，等待结算`;
    if (f > SPEC.total - SPEC.need) return `已失误 ${f} 根 · 本关无法通关，结算后自动止损退本`;
    const above = r.price >= r.target ? '当前这根暂时达标' : '当前这根暂未达标';
    return `还需 ${SPEC.need - p} 面旗 · 还可失误 ${SPEC.total - SPEC.need - f} 根 · ${above}`;
  },
  totalStake: () => int(totalStake()),
  stakers: () => `A9 · ${int(stakersAt(S.round, S.now) + (myTotal() > 0 ? 1 : 0))} 人参与`,
  mult: () => fmt(estMult(), 2) + ' A9',
  multTag: () => (estMult() >= SPEC.cap - 1e-9 ? '已触顶 5× 封顶' : `封顶 5× · 当前 ${fmt(estMult() / SPEC.cap * 100, 0)}%`),
  mineWin: () => '+' + int(myTotal() * estMult()) + ' A9',
  mineWinSub() {
    const rw = myTotal() * estMult();
    return `本金 ${int(myTotal())} 全退 · 奖励 20% 秒提 ${int(rw * SPEC.imm)} · 80% 14 天逐秒解锁`;
  },
  mineLose: () => '退 ' + int(S.my.early * 0.95 + S.my.late * 0.9) + ' A9',
  mineLoseSub: () => `止损 ${int(S.my.early * 0.05 + S.my.late * 0.1)} A9 销毁 · 不会爆仓`,
  // 锁仓弹层
  stkErr() {
    const v = stakeInput();
    if (!v) return '';
    if (v < SPEC.minStake) return '最低锁仓 100 A9';
    if (v > S.wallet.a9) return 'A9 余额不足';
    return '';
  },
  ocWin: () => '+' + int(stakeInput() * estMult(stakeInput())) + ' A9',
  ocWinSub() {
    const v = stakeInput(), rw = v * estMult(v);
    return `奖励 20% 秒提 ${int(rw * SPEC.imm)}，其余 ${int(rw * 0.8)} 分 14 天逐秒解锁；本金 100% 退回`;
  },
  ocLose() { const v = stakeInput(), k = phase() === 'early' ? 0.95 : 0.9; return '退 ' + int(v * k) + ' A9'; },
  ocLoseSub() { const v = stakeInput(), k = phase() === 'early' ? 0.05 : 0.1; return `仅止损 ${int(v * k)} A9（${k * 100}%）销毁，自动退回钱包`; },
  ocMult: () => fmt(estMult(stakeInput()), 2) + ' A9',
  // 金库
  vInt: () => int(vaultClaimable()),
  vDec: () => '.' + String(Math.floor((vaultClaimable() % 1) * 10000)).padStart(4, '0'),
  vRate: () => fmt(vaultRate(), 4),
  vPending: () => int(vaultPending()) + ' A9',
  vPaid: () => int(vaultPaid()) + ' A9',
  vBurned: () => int(vaultBurned()) + ' A9',
  vPct() {
    const t = activeTix()[0];
    return t ? fmt(clamp((S.now - t.settledAt) / SPEC.vest) * 100, 1) + '%' : '—';
  },
  vDay() {
    const t = activeTix()[0];
    if (!t) return '';
    const left = t.settledAt + SPEC.vest - S.now;
    return left > 0 ? `剩 ${dhms(left)}` : '已全部解锁';
  },
  tClaim: (i) => { const t = S.tickets[i]; return t ? int(tClaimable(t)) : '0'; },
  tPct: (i) => { const t = S.tickets[i]; return t ? fmt(clamp((S.now - t.settledAt) / SPEC.vest) * 100, 1) + '%' : ''; },
  coNow() { const c = cashoutCalc(); return int(c.get) + ' A9'; },
  coUnlocked() { return int(cashoutCalc().claim) + ' A9'; },
  coPart() { const c = cashoutCalc(); return `${int(c.pending)} × 30% = ${int(c.pending * SPEC.cashout)} A9`; },
  coBurn() { return int(cashoutCalc().burn) + ' A9'; },
  coWait() { const c = cashoutCalc(); return `等待全部解锁可多拿 ${int(c.burn)} A9`; },
  cashToday() {
    const t = activeTix()[0];
    if (!t) return '—';
    return fmt((SPEC.cashout + (1 - SPEC.cashout) * clamp((S.now - t.settledAt) / SPEC.vest)) * 100, 1) + '%';
  },
  // 预言
  pYes: () => fmt(predShare() * 100, 0) + '% 看多',
  pNo: () => fmt((1 - predShare()) * 100, 0) + '% 看空',
  // 控制台
  simClock() {
    const d = new Date(S.now * 1000);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  },
  simPhase() {
    const r = S.round, T = rt(r), ph = phase();
    const el = S.now - r.start;
    if (ph === 'settled') return `第 ${r.id} 关已结算 · 下一关 ${hms(r.nextOpenAt - S.now)} 后开启`;
    if (ph === 'push') return `第 ${r.id} 关 · 冲价第 ${Math.min(12, Math.floor((S.now - T.close) / H) + 1)} 根 K 线`;
    return `第 ${r.id} 关 · 开轮 T+${Math.floor(el / H)}H${pad(Math.floor((el % H) / 60))}M`;
  },
  sbClock() { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; },
};
const W = {
  seg1: () => clamp((S.now - S.round.start) / SPEC.early) * 100,
  seg2: () => clamp((S.now - S.round.start - SPEC.early) / (SPEC.lock - SPEC.early)) * 100,
  seg3: () => clamp((S.now - S.round.start - SPEC.lock) / SPEC.push) * 100,
  mult: () => estMult() / SPEC.cap * 100,
  tProg: (i) => { const t = S.tickets[i]; return t ? clamp((S.now - t.settledAt) / SPEC.vest) * 100 : 0; },
};
const DIS = {
  stakeValid: () => { const v = stakeInput(); return v >= SPEC.minStake && v <= S.wallet.a9; },
  canClaim: () => vaultClaimable() >= 0.0001,
  canCash: () => vaultPending() >= 1,
};

function updateLive() {
  document.querySelectorAll('[data-b]').forEach((el) => {
    const [k, a] = el.dataset.b.split(':');
    const f = B[k];
    if (f) { const v = f(a); if (el.textContent !== v) el.textContent = v; }
  });
  document.querySelectorAll('[data-w]').forEach((el) => {
    const [k, a] = el.dataset.w.split(':');
    const f = W[k];
    if (f) el.style.width = f(a).toFixed(2) + '%';
  });
  document.querySelectorAll('[data-dis]').forEach((el) => {
    const f = DIS[el.dataset.dis];
    if (f) el.disabled = !f();
  });
  document.querySelectorAll('[data-chart]').forEach((el) => {
    el.innerHTML = el.dataset.chart === 'cash' ? cashChartSVG() : raceChartSVG();
  });
  document.querySelectorAll('[data-ring]').forEach((el) => {
    const t = activeTix()[0];
    const p = t ? clamp((S.now - t.settledAt) / SPEC.vest) : 0;
    el.style.strokeDashoffset = String(327 * (1 - p));
  });
  const nowFlag = $('.flag.now');
  if (nowFlag) {
    const above = S.round.price >= S.round.target;
    nowFlag.classList.toggle('above', above);
    nowFlag.classList.toggle('below', !above);
  }
  const feedEl = $('[data-feed]');
  if (feedEl && feedEl.dataset.ver !== String(S.feedVer)) {
    feedEl.innerHTML = feedHTML();
    feedEl.dataset.ver = String(S.feedVer);
  }
  const sig = `${S.round.id}|${phase()}|${doneCount()}|${S.round.status}`;
  if (sig !== lastSig) { lastSig = sig; render(); }
}
let lastSig = '';

/* ========== 渲染：外壳 ========== */
function render(fresh = false) {
  const scroll = $('#view');
  const keep = fresh ? 0 : scroll.scrollTop;
  renderTop();
  const views = { stage: viewStage, vault: viewVault, chest: viewChest, team: viewTeam };
  scroll.innerHTML = `<div class="${fresh ? 'view-in' : ''}">${views[S.tab]()}</div>`;
  scroll.scrollTop = keep;
  renderDock();
  lastSig = `${S.round.id}|${phase()}|${doneCount()}|${S.round.status}`;
  updateLive();
}
function renderTop() {
  const w = S.wallet;
  $('#top').innerHTML = `
    <div class="brand"><span class="logo">A9</span><div class="brand-t"><b>财富大冒险</b><small data-b="topPhase"></small></div></div>
    ${w.connected
      ? `<button class="pill-btn" data-act="wallet">${coinA9(24)}<span class="num" data-b="balA9"></span></button>`
      : `<button class="pill-btn cta" data-act="wallet">${ico('wallet', 18)}连接钱包</button>`}
    <button class="icon-btn" data-act="settings" aria-label="设置">${ico('sliders', 18)}</button>`;
}
function renderDock() {
  const freeReady = FREE.some((f, i) => freeState(i) === 'ready');
  const items = [
    ['stage', 'flag', '冲关', phase() === 'early' && myTotal() === 0 && S.wallet.connected && !S.my.exited],
    ['vault', 'vault', '金库', vaultClaimable() >= 1],
    ['chest', 'chest', '宝箱', !S.free.claimed.bronze],
    ['team', 'team', '战队', freeReady],
  ];
  $('#dock').innerHTML = items.map(([k, i, l, b]) => `
    <button class="${S.tab === k ? 'on' : ''}" data-act="tab" data-arg="${k}">${ico(i, 22)}<span>${l}</span>${b ? '<i class="badge"></i>' : ''}</button>`).join('');
}

/* ========== 视图：冲关 ========== */
function viewStage() {
  const ph = phase();
  return heroStage(ph) + steps3(ph) + raceCard(ph) + poolCard(ph) + (myTotal() > 0 ? mineCard(ph) : '') + predictCard(ph) + historyCard();
}
function heroStage(ph) {
  const r = S.round, mine = myTotal(), w = S.wallet;
  const cls = { early: '', lock: '', push: 'hero--ink', settled: r.status === 'success' ? 'hero--green' : 'hero--gray' }[ph];
  const phName = { early: '头矿进行中', lock: '锁仓进行中', push: '封盘冲价中', settled: r.status === 'success' ? '本关通关' : '未通关 · 已止损' }[ph];
  const label = { early: '头矿窗口剩余 · 此时锁仓仅 5% 止损', lock: '距封盘还有 · 当前锁仓止损 10%', push: '冲价剩余 · 封盘中禁进禁出', settled: '' }[ph];
  let body = '', cta = '';
  if (ph === 'settled') {
    body = `<div class="hero-label">${r.status === 'success' ? '恭喜通关' : '本关未达标'}</div>
      <div class="hero-count">${r.passed}<small>/ 12 达标</small></div>
      <div class="hero-sub">下一关开启倒计时 <b class="num" data-b="heroCount"></b></div>`;
    if (r.status === 'success') {
      cta = mine > 0
        ? `<div class="hero-ctas"><button class="btn btn-white btn-block" data-act="tab" data-arg="vault">${ico('vault', 20)}去金库领取奖励</button></div>`
        : `<div class="hero-note">${ico('trophy', 18)}本关通关 · 奖池已按份均分给锁仓玩家</div>`;
    } else {
      cta = `<div class="hero-note">${ico('shield', 18)}${mine > 0 ? '本金已按止损自动退回钱包 · ' : ''}一半奖池 ${int(Math.floor(r.budget / 2))} A9 滚存进下一关</div>`;
    }
  } else {
    body = `<div class="hero-label">${label}</div><div class="hero-count" data-b="heroCount"></div>
      <div class="track"><div class="seg" style="flex:6"><i data-w="seg1"></i></div><div class="seg" style="flex:18"><i data-w="seg2"></i></div><div class="seg" style="flex:12"><i data-w="seg3"></i></div></div>
      <div class="track-labels"><span style="flex:6">头矿 6H</span><span style="flex:18">锁仓 18H</span><span style="flex:12">冲价 12H</span></div>`;
    if (ph === 'push') {
      cta = `<div class="hero-note">${ico('lock', 18)}<span>封盘中 · ${mine > 0 ? `我的锁仓 <b class="num">${int(mine)}</b> A9 正在冲关` : '本关已停止入场，可在下方预言结果'}</span></div>`;
    } else if (!w.connected) {
      cta = `<div class="hero-ctas"><button class="btn btn-white btn-block" data-act="wallet">${ico('wallet', 20)}连接钱包参赛</button></div>`;
    } else if (S.my.exited) {
      cta = `<div class="hero-note">${ico('exit', 18)}本关已提前解押 · 下一关再战</div>`;
    } else {
      cta = `<div class="hero-ctas">
        <button class="btn btn-white grow" data-act="stake">${mine > 0 ? '追加锁仓' : '锁仓参赛'}<span class="sub">${ph === 'early' ? '仅 5% 止损' : '10% 止损'}</span></button>
        ${mine > 0 ? `<button class="btn btn-glass" data-act="exit">解押</button>` : ''}
      </div>`;
    }
  }
  return `<section class="hero ${cls}">
    <span class="wm">${pad(r.id)}</span>
    <div class="hero-top"><span class="cart-tag">STAGE ${pad(r.id)}</span><span class="phase-pill">${ph !== 'settled' ? '<i class="live-dot"></i>' : ''}${phName}</span></div>
    ${body}${cta}
  </section>`;
}
function steps3(ph) {
  const on = (k) => {
    if (k === 'lock' && (ph === 'early' || ph === 'lock')) return 'on';
    if (k === 'push' && ph === 'push') return 'on ink';
    if (k === 'win' && ph === 'settled') return S.round.status === 'success' ? 'on green' : 'on ink';
    return '';
  };
  return `<button class="steps3" data-act="rules" style="width:100%">
    <span class="st ${on('lock')}">${ico('lock', 18)}锁仓 24H<small>头矿 6H 仅 5% 止损</small></span>
    <span class="arrow">${ico('chevR', 16)}</span>
    <span class="st ${on('push')}">${ico('chart', 18)}冲价 12H<small>8 / 12 根达标</small></span>
    <span class="arrow">${ico('chevR', 16)}</span>
    <span class="st ${on('win')}">${ico('trophy', 18)}通关分奖<small>单人封顶 5×</small></span>
  </button>`;
}
function raceCard(ph) {
  const r = S.round, T = rt(r);
  const curIdx = ph === 'push' ? Math.floor((S.now - T.close) / H) : -1;
  const flags = r.candles.map((c, i) => {
    if (c) return `<div class="flag ${c.pass ? 'pass' : 'fail'}">${c.pass ? ico('check', 14, 3) : ico('x', 12, 3)}</div>`;
    if (i === curIdx) return `<div class="flag now">${i + 1}</div>`;
    return `<div class="flag ${ph === 'push' ? '' : 'idle'}">${i + 1}</div>`;
  }).join('');
  const p = passedCount(), f = failedCount();
  const stCls = ph === 'settled' ? (r.status === 'success' ? 'win' : 'lose') : (p >= SPEC.need ? 'win' : (f > 4 ? 'lose' : ''));
  return `<section class="card">
    <div class="card-h"><h3>${ico('flag', 18)}冲价赛程</h3><span class="chip ${p >= 8 ? 'chip-green' : ''}">${ph === 'push' || ph === 'settled' ? `${p} / 12 达标` : '≥ 8 / 12 通关'}</span></div>
    <div class="price-row">
      <div><small>现价</small><b class="num" data-b="price"></b><div class="small ${r.price >= r.base ? 'up' : 'down'}" data-b="priceDelta"></div></div>
      <div class="ta-r"><small>目标价 · 基准 ${SPEC.targetMul}×</small><b class="num" style="color:var(--red-ink)">${usd(r.target)}</b><div class="small muted" data-b="targetGap"></div></div>
    </div>
    <div class="chart" data-chart="race"></div>
    <div class="flags">${flags}</div>
    <div class="flag-status ${stCls}">${ico(stCls === 'win' ? 'trophy' : stCls === 'lose' ? 'shield' : 'info', 18)}<span data-b="flagStatus"></span></div>
  </section>`;
}
function raceChartSVG() {
  const r = S.round, T = rt(r), Wd = 340, Hd = 130, px = 4, py = 12;
  const t0 = r.start, t1 = T.end;
  const pts = r.hist.slice();
  if (r.status === 'active') pts.push([Math.min(S.now, t1), r.price]);
  const vals = pts.map((q) => q[1]);
  const lo = Math.min(r.base * 0.95, ...vals) * 0.99, hi = Math.max(r.target * 1.1, ...vals) * 1.01;
  const x = (t) => px + (t - t0) / (t1 - t0) * (Wd - 2 * px);
  const y = (v) => Hd - py - (v - lo) / (hi - lo) * (Hd - 2 * py);
  const line = pts.map((q, i) => (i ? 'L' : 'M') + x(q[0]).toFixed(1) + ' ' + y(q[1]).toFixed(1)).join('');
  const last = pts[pts.length - 1];
  const area = `${line}L${x(last[0]).toFixed(1)} ${Hd}L${x(pts[0][0]).toFixed(1)} ${Hd}Z`;
  const dots = r.candles.map((c, i) => c ? `<circle cx="${x(T.close + (i + 1) * H).toFixed(1)}" cy="${y(c.close).toFixed(1)}" r="3" fill="${c.pass ? 'var(--green)' : 'var(--red)'}" stroke="var(--surface)" stroke-width="1.5"/>` : '').join('');
  return `<svg viewBox="0 0 ${Wd} ${Hd}" preserveAspectRatio="none">
    <defs><linearGradient id="gArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--red)" stop-opacity=".18"/><stop offset="1" stop-color="var(--red)" stop-opacity="0"/></linearGradient></defs>
    <rect class="ch-early" x="${x(t0)}" y="0" width="${x(T.earlyEnd) - x(t0)}" height="${Hd}" rx="6"/>
    <rect class="ch-push" x="${x(T.close)}" y="0" width="${x(t1) - x(T.close)}" height="${Hd}" rx="6"/>
    <line class="ch-base" x1="${px}" x2="${Wd - px}" y1="${y(r.base)}" y2="${y(r.base)}"/>
    <line class="ch-target" x1="${px}" x2="${Wd - px}" y1="${y(r.target)}" y2="${y(r.target)}"/>
    <path class="ch-area" d="${area}"/>
    <path class="ch-line" d="${line}"/>
    ${dots}
    <text class="ch-lbl" x="${x(t0) + 6}" y="11">头矿</text>
    <text class="ch-lbl" x="${x(T.close) + 6}" y="11">封盘 · 冲价 12H</text>
    <text class="ch-lbl red" x="${Wd - px - 4}" y="${y(r.target) - 4}" text-anchor="end">目标 ${usd(r.target)}</text>
    <text class="ch-lbl" x="${Wd - px - 4}" y="${y(r.base) + 11}" text-anchor="end">基准 ${usd(r.base)}</text>
    ${r.status === 'active' ? `<circle class="ch-ring" cx="${x(last[0])}" cy="${y(last[1])}" r="5"/><circle class="ch-now" cx="${x(last[0])}" cy="${y(last[1])}" r="4"/>` : ''}
  </svg>`;
}
function poolCard(ph) {
  const r = S.round;
  const left = Math.floor(S.proto.poolRemaining / SPEC.baseReward);
  return `<section class="card">
    <div class="card-h"><h3>${ico('trophy', 18)}本关奖池</h3><button class="chip" data-act="rules">${ico('info', 14)}规则</button></div>
    <div class="grid2">
      <div class="stat"><small>奖池总额</small><b>${int(r.budget)}</b><span>A9${r.carryIn ? ` · 含上关滚存 ${int(r.carryIn)}` : ''}</span></div>
      <div class="stat"><small>${ph === 'push' || ph === 'settled' ? '封盘锁仓' : '全网锁仓'}</small><b data-b="totalStake"></b><span data-b="stakers"></span></div>
    </div>
    ${ph === 'settled' ? '' : `<div class="mult">
      <div class="mult-top"><div><small>${ph === 'push' ? '通关后每 1 A9 可分' : '当前每锁 1 A9 预计可分'}</small><b data-b="mult"></b></div><span class="chip chip-yellow" data-b="multTag"></span></div>
      <div class="bar"><i data-w="mult"></i></div>
    </div>`}
    <div class="foot-note">奖池分完为止：主奖池剩余 ${int(S.proto.poolRemaining)} A9（约可再开 ${left} 关），累计销毁 ${int(S.proto.burned)} A9。${ph === 'early' || ph === 'lock' ? '预估随新增锁仓实时变化，以封盘时为准。' : ''}</div>
  </section>`;
}
function mineCard(ph) {
  const r = S.round;
  const settled = ph === 'settled';
  return `<section class="card">
    <div class="card-h"><h3>${ico('user', 18)}我的本关仓位</h3><span class="chip chip-red">${int(myTotal())} A9</span></div>
    <div class="pos-rows">
      <div class="stat"><small>头矿仓位 · 5% 止损</small><b>${int(S.my.early)}</b><span>A9 · 前 6H 锁入</span></div>
      <div class="stat"><small>普通仓位 · 10% 止损</small><b>${int(S.my.late)}</b><span>A9 · 6H 后锁入</span></div>
    </div>
    ${settled ? '' : `<div class="ocs">
      <div class="oc oc-win"><small>${ico('trophy', 14)}若通关</small><b data-b="mineWin"></b><span data-b="mineWinSub"></span></div>
      <div class="oc oc-lose"><small>${ico('shield', 14)}若未通关</small><b data-b="mineLose"></b><span data-b="mineLoseSub"></span></div>
    </div>`}
    ${settled ? `<div class="notice ${r.status === 'success' ? 'blue' : 'gray'}" style="margin:0">${ico(r.status === 'success' ? 'vault' : 'shield', 18)}${r.status === 'success' ? '奖励已进入金库：本金 + 20% 现在可领，其余 14 天逐秒解锁' : '已按止损规则自动退回钱包'}</div>` : ''}
  </section>`;
}
function predShare() {
  const p = passedCount(), f = failedCount();
  return clamp(0.52 + (p - f) * 0.07 + (S.round.price >= S.round.target ? 0.04 : -0.04), 0.1, 0.9);
}
function predictCard(ph) {
  if (ph === 'settled' || !S.wallet.connected) return '';
  if (ph !== 'push') {
    return `<section class="card"><div class="card-h"><h3>${ico('eye', 18)}观众席 · 预言擂台</h3><span class="chip">封盘后开放</span></div>
      <div class="muted small" style="line-height:1.6">封盘后可免费预言本关能否通关，新用户首关赠 500 A9 体验金；没锁仓的朋友也能来围观。</div></section>`;
  }
  const pk = S.predict;
  return `<section class="card"><div class="card-h"><h3>${ico('eye', 18)}观众席 · 预言擂台</h3><span class="chip chip-blue">500 A9 体验金</span></div>
    <div class="pred">
      <button class="yes ${pk && pk.pick === 'yes' ? 'picked' : ''}" data-act="predict" data-arg="yes" ${pk ? 'disabled' : ''}><b>能通关</b><span data-b="pYes"></span></button>
      <button class="no ${pk && pk.pick === 'no' ? 'picked' : ''}" data-act="predict" data-arg="no" ${pk ? 'disabled' : ''}><b>会失败</b><span data-b="pNo"></span></button>
    </div>
    <div class="foot-note">${pk ? `已预言「${pk.pick === 'yes' ? '能通关' : '会失败'}」· 猜中预计得 ${int(pk.stake * pk.mult)} A9（按同侧人数均分）` : '同侧人数越少，猜中分得越多。体验金不可提取，猜中奖励可提取。'}</div>
  </section>`;
}
function historyCard() {
  const items = S.proto.rounds.slice().reverse().map((h) => `<div class="hist-i ${h.status}"><small>第 ${h.id} 关</small><b>${h.status === 'success' ? '通关' : '未通关'} ${h.passed}/12</b></div>`).join('');
  const r = S.round;
  const live = r.status === 'active' ? `<div class="hist-i live"><small>第 ${r.id} 关</small><b>进行中</b></div>` : '';
  return `<section class="card"><div class="card-h"><h3>${ico('clock', 18)}关卡记录</h3><span class="chip chip-green">通关 ${S.proto.success} 次</span></div>
    <div class="hist">${items}${live}</div></section>`;
}

/* ========== 视图：金库 ========== */
function viewVault() {
  const tix = S.tickets;
  const act = activeTix();
  const hero = `<section class="hero hero--blue">
    <span class="wm" style="font-size:110px">${ico('vault', 120, 1.4)}</span>
    <div class="hero-top"><span class="cart-tag">VAULT</span><span class="phase-pill">${vaultRate() > 0 ? '<i class="live-dot"></i>逐秒解锁中' : '暂无解锁中奖励'}</span></div>
    <div class="hero-label">现在可领取</div>
    <div class="ticker"><b data-b="vInt"></b><span data-b="vDec"></span><em>A9</em></div>
    <div class="v-rate">+<span data-b="vRate"></span> A9 / 秒</div>
    <div class="hero-ctas">
      <button class="btn btn-white grow" style="color:var(--blue-d)" data-act="claim" data-dis="canClaim">${ico('unlock', 20)}领取</button>
      <button class="btn btn-glass" data-act="cashout" data-dis="canCash">${ico('bolt', 18)}3 折急提</button>
    </div>
  </section>`;
  if (!tix.length) {
    return hero + `<section class="card"><div class="empty"><div class="ei">${ico('vault', 30)}</div>通关后，奖励会在这里逐秒解锁。<br>本金与 20% 奖励可立即领取。</div><button class="btn btn-red btn-block" data-act="tab" data-arg="stage">去冲关</button></section>`;
  }
  const ring = act.length ? `<section class="card">
    <div class="card-h"><h3>${ico('unlock', 18)}14 天逐秒解锁</h3><span class="chip chip-blue" data-b="vDay"></span></div>
    <div class="ring-wrap">
      <div class="ring"><svg viewBox="0 0 120 120" width="120" height="120"><circle class="ring-bg" cx="60" cy="60" r="52"/><circle class="ring-fg" cx="60" cy="60" r="52" stroke-dasharray="327" data-ring="1"/></svg>
        <div class="rt"><b data-b="vPct"></b><small>已解锁</small></div></div>
      <div class="legend">
        <div><span><i style="background:var(--blue)"></i>可领取</span><b data-b="vInt"></b></div>
        <div><span><i style="background:var(--surface-3)"></i>待解锁</span><b data-b="vPending"></b></div>
        <div><span><i style="background:var(--green)"></i>累计已领</span><b data-b="vPaid"></b></div>
        <div><span><i style="background:var(--red)"></i>急提销毁</span><b data-b="vBurned"></b></div>
      </div>
    </div>
  </section>
  <section class="card">
    <div class="card-h"><h3>${ico('bolt', 18)}急提价值曲线</h3><span class="chip chip-yellow">今天急提到手 <b class="num" data-b="cashToday" style="margin-left:4px"></b></span></div>
    <div class="chart" data-chart="cash"></div>
    <div class="foot-note">3 折急提只作用于「尚未解锁」的部分：已解锁的 100% 到手，未解锁的按 30% 秒到、70% 销毁。每多等 1 天，锁定奖励的急提到手比例 +5%，满 14 天即 100%。</div>
  </section>` : '';
  const list = tix.map((t, i) => {
    if (t.status === 'success') {
      return `<div class="tk"><div class="tk-h"><b>第 ${t.round} 关 · 通关 ${t.passed}/12</b><span class="chip ${t.cashed ? '' : 'chip-blue'}">${t.cashed ? '已急提结清' : `解锁 <span class="num" data-b="tPct:${i}" style="margin-left:3px"></span>`}</span></div>
        <div class="tk-g"><div>本金<b>${int(t.principal)}</b></div><div>奖励<b>${int(t.reward)}</b></div><div>可领<b data-b="tClaim:${i}"></b></div></div>
        ${t.cashed ? '' : `<div class="bar blue"><i data-w="tProg:${i}"></i></div>`}</div>`;
    }
    if (t.status === 'exited') {
      return `<div class="tk"><div class="tk-h"><b>第 ${t.round} 关 · 提前解押</b><span class="chip">已退 85%</span></div>
        <div class="tk-g"><div>本金<b>${int(t.principal)}</b></div><div>已退回<b>${int(t.refund)}</b></div><div>销毁<b>${int(t.principal - t.refund)}</b></div></div></div>`;
    }
    return `<div class="tk"><div class="tk-h"><b>第 ${t.round} 关 · 未通关 ${t.passed}/12</b><span class="chip">已自动退本</span></div>
      <div class="tk-g"><div>本金<b>${int(t.principal)}</b></div><div>已退回<b>${int(t.refund)}</b></div><div>止损<b>${int(t.principal - t.refund)}</b></div></div></div>`;
  }).join('');
  return hero + ring + `<section class="card"><div class="card-h"><h3>${ico('book', 18)}关卡票据</h3><span class="chip">${tix.length} 张</span></div>${list}</section>`;
}
function cashChartSVG() {
  const t = activeTix()[0];
  const Wd = 340, Hd = 120, px = 8, py = 14;
  const x = (d) => px + d / 14 * (Wd - 2 * px), y = (v) => Hd - py - (v - 0.2) / 0.85 * (Hd - 2 * py);
  const d = t ? clamp((S.now - t.settledAt) / SPEC.vest) * 14 : 0;
  const v = SPEC.cashout + (1 - SPEC.cashout) * d / 14;
  const grid = [0, 7, 14].map((g) => `<line x1="${x(g)}" x2="${x(g)}" y1="${py - 6}" y2="${Hd - py}" stroke="var(--line)" stroke-dasharray="2 3"/><text class="ch-lbl" x="${x(g)}" y="${Hd - 2}" text-anchor="${g === 0 ? 'start' : g === 14 ? 'end' : 'middle'}">第 ${g} 天</text>`).join('');
  return `<svg viewBox="0 0 ${Wd} ${Hd}">
    ${grid}
    <path d="M${x(0)} ${y(0.3)}L${x(14)} ${y(1)}L${x(14)} ${Hd - py}L${x(0)} ${Hd - py}Z" fill="var(--yellow)" opacity=".16"/>
    <path d="M${x(0)} ${y(0.3)}L${x(14)} ${y(1)}" stroke="var(--yellow)" stroke-width="3" stroke-linecap="round"/>
    <text class="ch-lbl" x="${x(0) + 4}" y="${y(0.3) - 6}">30%</text>
    <text class="ch-lbl" x="${x(14) - 4}" y="${y(1) - 6}" text-anchor="end">100%</text>
    <line x1="${x(d)}" x2="${x(d)}" y1="${y(v)}" y2="${Hd - py}" stroke="var(--ink)" stroke-width="1.5"/>
    <circle cx="${x(d)}" cy="${y(v)}" r="6" fill="var(--ink)" stroke="var(--surface)" stroke-width="2.5"/>
    <text class="ch-lbl" style="fill:var(--ink)" x="${clamp(x(d), 40, Wd - 40)}" y="${y(v) - 12}" text-anchor="middle">今天 ${fmt(v * 100, 1)}%</text>
  </svg>`;
}
function cashoutCalc() {
  let claim = 0, pending = 0;
  activeTix().forEach((t) => { claim += tClaimable(t); pending += tPending(t); });
  return { claim, pending, get: claim + pending * SPEC.cashout, burn: pending * (1 - SPEC.cashout) };
}

/* ========== 视图：宝箱 ========== */
function viewChest() {
  const freeBanner = !S.free.claimed.bronze ? `<div class="free-banner">${chestSVG('bronze', 50)}<div class="grow"><b>新手礼 · 青铜新手箱</b><small>200 A9 · 免助力秒开</small></div><button class="btn btn-red btn-sm" data-act="freeChest" data-arg="0">免费开</button></div>` : '';
  const cards = CHESTS.map((c) => {
    const t = TIER[c.id], baseW = c.base / c.max * 100;
    const per = Math.floor(c.base / c.price);
    if (c.id === 'legendary') {
      return `<button class="chest-card wide" data-act="buyChest" data-arg="${c.id}" style="--tcol:${t.trim}">
        <span class="ribbon">单价最优</span>
        <div class="art">${chestSVG(c.id, 112)}</div>
        <div class="grow" style="display:flex;flex-direction:column;gap:6px;min-width:0">
          <div class="nm">${c.name}</div>
          <div class="pr num">${fmt(c.price)}<small>GRAM</small></div>
          <div class="rg">${int(c.base)} – ${int(c.max)} A9</div>
          <div class="range"><i style="width:${baseW}%"></i><em style="left:${baseW}%"></em></div>
          <div class="per">每 GRAM 保底 <b>${int(per)}</b> A9</div>
        </div></button>`;
    }
    return `<button class="chest-card" data-act="buyChest" data-arg="${c.id}" style="--tcol:${t.body};--tsoft:${t.soft}">
      <div class="art">${chestSVG(c.id, 92)}</div>
      <div class="nm">${c.name}</div>
      <div class="pr num">${fmt(c.price, 2)}<small>GRAM</small></div>
      <div class="rg">${int(c.base)} – ${int(c.max)} A9</div>
      <div class="range"><i style="width:${baseW}%"></i><em style="left:${baseW}%"></em></div>
      <div class="per">每 GRAM 保底 <b>${int(per)}</b> A9</div>
    </button>`;
  }).join('');
  const odds = ODDS.map((o) => `<div class="odds-row"><span class="pc">${o.w}%</span><div><b>${o.name}</b><small>加赠 = 最大加赠 × ${o.lo * 100}%–${o.hi * 100}%</small></div><div class="bar ${o.key === 'jackpot' ? 'red' : o.key === 'lucky' ? 'blue' : ''}" style="margin:0"><i style="width:${o.w}%"></i></div></div>`).join('');
  const mine = S.opened.length ? S.opened.slice(0, 6).map((o) => `<div class="feed-i">${chestSVG(o.tier, 36)}<div><span class="who">${o.name}</span><small>保底 ${int(o.base)} + 加赠 ${int(o.bonus)}</small></div><span class="amt">+${int(o.base + o.bonus)}</span></div>`).join('') : `<div class="muted small" style="padding:6px 2px">还没有开箱记录</div>`;
  return `<section class="mall-hero">
      <div class="art">${chestSVG('gold', 104)}</div>
      <h2>宝箱商城</h2>
      <p>保底 + 随机加赠，合并一笔直发钱包<br>每单仅加收 0.06 GRAM 配送 Gas</p>
      ${freeBanner}
    </section>
    <div class="chest-grid">${cards}</div>
    <section class="card"><div class="card-h"><h3>${ico('dice', 18)}加赠概率公示</h3><span class="chip">期望 +${fmt(EV_RATIO * 100, 2)}%</span></div>
      ${odds}
      <div class="foot-note">期望到手 = 保底 + 最大加赠 × ${fmt(EV_RATIO * 100, 2)}%。档位越高，每 GRAM 保底越多（青铜 1,515 → 传说 2,050 A9）。</div>
    </section>
    <section class="card"><div class="card-h"><h3>${ico('eye', 18)}实时开箱</h3><span class="chip chip-red"><i class="live-dot" style="background:var(--red)"></i>LIVE</span></div><div class="feed" data-feed data-ver=""></div></section>
    <section class="card"><div class="card-h"><h3>${ico('book', 18)}我的开箱</h3><span class="chip">${S.opened.length} 次</span></div><div class="feed">${mine}</div></section>`;
}
const MASKS = ['UQAx…3fK1', 'EQD9…a07c', 'UQCk…Lm22', 'TG·**4821', 'UQB2…9QeP', 'TG·**0937', 'EQAa…t5Wn', 'UQDf…77Hs'];
function rollBonus(c) {
  let r = Math.random() * 100, tier = ODDS[0];
  for (const o of ODDS) { if (r < o.w) { tier = o; break; } r -= o.w; }
  const ratio = tier.lo + Math.random() * (tier.hi - tier.lo);
  return { bonus: Math.floor((c.max - c.base) * ratio), tier: tier.key, label: tier.name };
}
function genFeed() {
  const w = [40, 25, 18, 10, 6, 1];
  let x = Math.random() * 100, idx = 0;
  for (let i = 0; i < w.length; i++) { if (x < w[i]) { idx = i; break; } x -= w[i]; }
  const c = CHESTS[idx], rb = rollBonus(c);
  return { who: MASKS[Math.floor(Math.random() * MASKS.length)], tier: c.id, name: c.name, total: c.base + rb.bonus, crit: rb.tier, label: rb.label };
}
function feedHTML() {
  return S.feed.slice(-5).reverse().map((f) => `<div class="feed-i">${chestSVG(f.tier, 36)}<div><span class="who">${f.who}</span><small>${f.name} · ${f.label}</small></div><span class="amt" style="${f.crit === 'jackpot' ? 'color:var(--red-ink)' : ''}">+${int(f.total)}</span></div>`).join('');
}

/* ========== 视图：战队 ========== */
function freeState(i) {
  const f = FREE[i], s = S.free;
  if (s.claimed[f.id]) return 'done';
  if (i > 0 && !s.claimed[FREE[i - 1].id]) return 'locked';
  if (s.assists >= f.assists && s.volume >= f.vol && s.tg >= f.tg) return 'ready';
  return 'progress';
}
function viewTeam() {
  const t = S.team, s = S.free;
  const req = (label, cur, need, unit = '') => need > 0 ? `<div class="req"><span>${label}</span><span class="mini"><i class="${cur >= need ? 'ok' : ''}" style="width:${clamp(cur / need) * 100}%"></i></span><em>${fmt(Math.min(cur, need), unit ? 1 : 0)}/${fmt(need)}${unit}</em></div>` : '';
  const ladder = FREE.map((f, i) => {
    const st = freeState(i);
    const right = st === 'done' ? `<span class="chip chip-green">${ico('check', 12, 3)}已领</span>`
      : st === 'ready' ? `<button class="btn btn-red btn-sm" data-act="freeChest" data-arg="${i}">开启</button>`
        : st === 'locked' ? `<span class="chip">${ico('lock', 12)}待解锁</span>` : `<span class="chip chip-blue">进行中</span>`;
    return `<div class="rung ${st}">${chestSVG(f.id, 54)}<div style="min-width:0"><b>${f.name}</b><span class="rw">${int(f.reward)} A9</span>
      ${f.assists === 0 ? '<div class="req" style="grid-template-columns:1fr"><span>免助力 · 秒开</span></div>' : ''}
      ${req('好友助力', s.assists, f.assists)}${req('战队流水', s.volume, f.vol, ' GRAM')}${req('TG 群人数', s.tg, f.tg)}
    </div>${right}</div>`;
  }).join('');
  const friends = t.friends.map((f) => `<div class="friend"><div class="avatar" style="background:${f.c}">${f.n.slice(0, 1)}</div><div><b>${f.n}</b><small>${f.s}</small></div><span class="amt">${f.r ? '+' + int(f.r) : '<span class="muted">—</span>'}</span></div>`).join('');
  const buckets = S.buckets.map((b) => `<div class="bucket"><div class="row between"><span>${b.k}</span><b>${int(b.cap - b.used)} / ${int(b.cap)}</b></div><div class="bar blue"><i style="width:${(1 - b.used / b.cap) * 100}%"></i></div></div>`).join('');
  const capAll = S.buckets.reduce((a, b) => a + b.cap, 0), usedAll = S.buckets.reduce((a, b) => a + b.used, 0);
  const eligible = myTotal() >= SPEC.minStake && S.round.status === 'active';
  return `<section class="hero hero--blue">
      <span class="wm">${ico('team', 130, 1.3)}</span>
      <div class="hero-top"><span class="cart-tag">SQUAD</span><span class="phase-pill">${t.friends.length} 位好友</span></div>
      <div class="hero-label">我的战队</div>
      <div class="hero-count" style="font-size:34px">${t.name}</div>
      <div class="rebates"><span>好友购箱 返 6%</span><span>好友通关奖金 返 8%</span><span>1 次购箱 = 3 次助力</span></div>
      <div class="invite"><code>t.me/A9QuestBot?start=${t.code}</code><button class="icon-btn" data-act="copyInvite">${ico('copy', 16)}</button><button class="icon-btn" data-act="shareInvite">${ico('share', 16)}</button></div>
    </section>
    <section class="card"><div class="card-h"><h3>${ico('gift', 18)}返佣收益</h3><span class="chip chip-green">累计 ${int(t.chestRebate + t.stakeRebate)} A9</span></div>
      <div class="grid2"><div class="stat"><small>购箱返佣 6%</small><b>${int(t.chestRebate)}</b><span>A9 · 已直发钱包</span></div><div class="stat"><small>通关返佣 8%</small><b>${int(t.stakeRebate)}</b><span>A9 · 随好友领取发放</span></div></div>
    </section>
    <section class="card"><div class="card-h"><h3>${ico('chest', 18)}战队任务宝箱</h3><span class="chip">5 阶</span></div>
      <div class="ladder">${ladder}</div>
      <div class="foot-note">青铜 / 白银奖励先入待激活金库：任意购箱、参与锁仓或邀请 1 位好友购箱即永久激活。</div>
    </section>
    <section class="card"><div class="card-h"><h3>${ico('dice', 18)}本关空投 · 100,000 A9</h3><span class="chip ${eligible ? 'chip-green' : ''}">${eligible ? '已获资格' : '锁仓 ≥ 100 A9 即入池'}</span></div>
      <div class="muted small" style="line-height:1.6">每关等权抽奖，人人机会相同、与锁仓多少无关。结算后用 SHA-256 种子确定性开奖并公示，任何人可复验。</div>
    </section>
    <section class="card"><div class="card-h"><h3>${ico('team', 18)}好友动态</h3><span class="chip">${t.friends.length} 人</span></div>${friends}</section>
    <section class="card"><div class="card-h"><h3>${ico('shield', 18)}推广熔断账本</h3><span class="chip">剩余 ${fmt((1 - usedAll / capAll) * 100, 1)}%</span></div>
      <div class="muted small" style="margin-bottom:6px">总硬顶 ${int(capAll)} A9 · 6 个独立额度桶，用完即停、绝不超发</div>${buckets}
    </section>`;
}

/* ========== 弹层框架 ========== */
let curSheet = null;
function openSheet(html) {
  closeSheet(true);
  const w = document.createElement('div');
  w.className = 'sheet-wrap';
  w.innerHTML = `<div class="backdrop" data-act="closeSheet"></div><div class="sheet"><div class="grab"></div>${html}</div>`;
  $('#layer').appendChild(w);
  curSheet = w;
  requestAnimationFrame(() => requestAnimationFrame(() => w.classList.add('open')));
  updateLive();
  return w;
}
function setSheet(w, html) {
  if (!w || !w.isConnected) return;
  w.querySelector('.sheet').innerHTML = `<div class="grab"></div>${html}`;
  updateLive();
}
function closeSheet(instant = false) {
  const w = curSheet;
  if (!w) return;
  curSheet = null;
  if (instant) { w.remove(); return; }
  w.classList.remove('open');
  setTimeout(() => w.remove(), 340);
}
function closeAllLayers() { $('#layer').innerHTML = ''; curSheet = null; }
const shHead = (title, extra = '') => `<div class="sh-head sh-h"><h3>${title}</h3><div class="row">${extra}<button class="icon-btn" data-act="closeSheet" aria-label="关闭">${ico('x', 18)}</button></div></div>`;

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.innerHTML = (kind === 'ok' ? ico('check', 16, 3) : kind === 'err' ? ico('info', 16) : '') + `<span>${msg}</span>`;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 260); }, 2200);
}

/** 模拟链上交易：签名 → 广播 → 合约确认 */
function runTx({ title, desc, gas, onDone, okTitle = '交易已确认', okText = '', okBtn = '完成', after }) {
  if (!S.wallet.connected) { openConnect(); return; }
  if (S.wallet.gram < gas) { toast('GRAM 余额不足以支付 Gas', 'err'); SFX.err(); return; }
  const steps = ['在钱包中确认签名', '广播到 TON 网络', '合约执行确认'];
  const w = openSheet(`${shHead(title)}<div class="muted small" style="line-height:1.6">${desc}</div>
    <ol class="tx-steps">${steps.map((s) => `<li><span class="tx-dot">${ico('check', 14, 3)}</span>${s}</li>`).join('')}</ol>
    ${gas > 0 ? `<div class="notice gray">${coinGram(18)}网络 Gas ${gas} GRAM · 未用完部分原路找零</div>` : ''}`);
  const lis = () => w.querySelectorAll('.tx-steps li');
  let i = 0;
  const next = () => {
    const L = lis();
    if (!L.length) return;
    if (i > 0) { L[i - 1].classList.remove('active'); L[i - 1].classList.add('done'); SFX.tap(); }
    if (i < L.length) { L[i].classList.add('active'); i += 1; setTimeout(next, 650); return; }
    S.wallet.gram = Math.max(0, S.wallet.gram - gas);
    const extra = onDone && onDone();
    render();
    if (after) { closeSheet(); after(extra); return; }
    SFX.ok(); buzz(20);
    setSheet(w, `<div class="tx-ok"><div class="big-check">${ico('check', 40, 3)}</div><h3>${okTitle}</h3><p>${typeof okText === 'function' ? okText(extra) : okText}</p><button class="btn btn-red btn-block" data-act="closeSheet">${okBtn}</button></div>`);
  };
  setTimeout(next, 250);
}

/* ---------- 钱包 ---------- */
function openConnect() {
  openSheet(`${shHead('连接钱包')}
    <div class="notice blue">${ico('info', 18)}演示环境：不会发起真实连接，不会请求签名</div>
    ${[['Tonkeeper', '#1F2937', 'T'], ['MyTonWallet', '#0A9BE0', 'M'], ['Telegram Wallet', '#2AABEE', 'W']].map(([n, c, l]) => `
      <button class="wallet-opt" data-act="connect" data-arg="${n}"><span class="wi" style="background:${c}">${l}</span><span class="grow">${n}<small>TON Connect</small></span>${ico('chevR', 18)}</button>`).join('')}
    <div class="fine">连接即表示同意《用户协议》。A9 不托管任何资产，所有锁仓与领取均由链上合约执行。</div>`);
}
function openWallet() {
  const w = S.wallet;
  openSheet(`${shHead('我的钱包')}
    <div class="row" style="margin-bottom:14px"><span class="wallet-opt" style="margin:0;box-shadow:none;flex:1"><span class="wi" style="background:#1F2937">T</span><span class="grow">${w.name}<small class="num">${w.addr}</small></span><span class="chip chip-green">已连接</span></span></div>
    <div class="bal-card">
      <div class="stat"><small class="row">${coinA9(16)}A9</small><b data-b="balA9"></b><span>可锁仓 / 可交易</span></div>
      <div class="stat"><small class="row">${coinGram(16)}GRAM</small><b data-b="balGram"></b><span>用于购箱与 Gas</span></div>
    </div>
    <div class="btn-row" style="margin-bottom:10px"><button class="btn btn-ghost grow btn-sm" data-act="faucet">${ico('gift', 16)}演示水龙头</button><button class="btn btn-outline-red grow btn-sm" data-act="disconnect">${ico('exit', 16)}断开</button></div>
    <div class="fine">水龙头仅在演示环境可用：+50 GRAM、+20,000 A9。</div>`);
}

/* ---------- 锁仓 ---------- */
function stakeInput() {
  const el = $('#stakeAmt');
  if (!el) return 0;
  return Number(String(el.value).replace(/[^\d]/g, '')) || 0;
}
function setStake(v) {
  const el = $('#stakeAmt'), rg = $('#stakeRange');
  v = Math.max(0, Math.floor(v));
  if (el) el.value = v ? int(v) : '';
  if (rg) { const p = S.wallet.a9 > 0 ? clamp(v / S.wallet.a9) * 1000 : 0; rg.value = String(p); rg.style.setProperty('--p', p / 10 + '%'); }
  updateLive();
}
function openStake() {
  if (!S.wallet.connected) { openConnect(); return; }
  const ph = phase();
  if (ph !== 'early' && ph !== 'lock') { toast('已封盘，暂停锁仓', 'err'); return; }
  const early = ph === 'early';
  openSheet(`${shHead(`锁仓参赛 · 第 ${S.round.id} 关`, `<span class="chip ${early ? 'chip-red' : ''}">${early ? '头矿 · 5% 止损' : '普通 · 10% 止损'}</span>`)}
    ${early
      ? `<div class="notice red">${ico('clock', 18)}<span>头矿窗口剩余 <b class="num" data-b="earlyLeft"></b>，窗口结束后锁仓止损变为 10%</span></div>`
      : `<div class="notice gray">${ico('clock', 18)}<span>距封盘 <b class="num" data-b="closeLeft"></b>，封盘后禁进禁出</span></div>`}
    <div class="amt-box"><input id="stakeAmt" inputmode="numeric" autocomplete="off" value="10,000" aria-label="锁仓数量"><span>A9</span></div>
    <div class="bal-line"><span>可用 <b data-b="balA9"></b> A9</span><span class="err" data-b="stkErr"></span></div>
    <div class="qchips">${[100, 1000, 10000, 50000].map((v) => `<button data-act="stakeChip" data-arg="${v}">${int(v)}</button>`).join('')}<button data-act="stakeChip" data-arg="max">全部</button></div>
    <input type="range" id="stakeRange" min="0" max="1000" value="0" aria-label="锁仓比例">
    <div class="ocs">
      <div class="oc oc-win"><small>${ico('trophy', 14)}若通关 · 8/12 达标</small><b data-b="ocWin"></b><span data-b="ocWinSub"></span></div>
      <div class="oc oc-lose"><small>${ico('shield', 14)}若未通关</small><b data-b="ocLose"></b><span data-b="ocLoseSub"></span></div>
    </div>
    <div style="margin-top:8px">
      <div class="kv"><span>预计每 1 A9 可分</span><b data-b="ocMult"></b></div>
      <div class="kv"><span>提前解押</span><b>封盘前可退 85%</b></div>
      <div class="kv"><span>网络 Gas</span><b>${SPEC.stakeGas} GRAM</b></div>
    </div>
    <div class="fine">预估按当前全网锁仓计算，封盘前会随新增锁仓变化；单人奖励封顶为本金 5×，超额部分 100% 滚存下一关。</div>
    <div class="sh-foot"><button class="btn btn-red btn-block" data-act="stakeConfirm" data-dis="stakeValid">${ico('lock', 20)}确认锁仓</button></div>`);
  setStake(Math.min(10000, S.wallet.a9));
  const inp = $('#stakeAmt'), rg = $('#stakeRange');
  inp.addEventListener('input', () => {
    const v = stakeInput();
    inp.value = v ? int(v) : '';
    const p = S.wallet.a9 > 0 ? clamp(v / S.wallet.a9) * 1000 : 0;
    rg.value = String(p); rg.style.setProperty('--p', p / 10 + '%');
    updateLive();
  });
  rg.addEventListener('input', () => {
    const p = Number(rg.value) / 1000;
    let v = S.wallet.a9 * p;
    v = v > 1000 ? Math.round(v / 100) * 100 : Math.round(v);
    inp.value = v ? int(v) : '';
    rg.style.setProperty('--p', p * 100 + '%');
    updateLive();
  });
}
function confirmStake() {
  const v = stakeInput(), ph = phase();
  if (v < SPEC.minStake || v > S.wallet.a9) return;
  if (ph !== 'early' && ph !== 'lock') { closeSheet(); toast('已封盘，锁仓未提交', 'err'); return; }
  const early = ph === 'early';
  runTx({
    title: '锁仓确认中', gas: SPEC.stakeGas,
    desc: `向 RoundController 转入 ${int(v)} A9，生成第 ${S.round.id} 关 StakeTicket（${early ? '头矿 5%' : '普通 10%'} 止损档）。`,
    onDone() {
      const tier = phase() === 'early' ? 'early' : 'late';
      S.wallet.a9 -= v; S.my[tier] += v;
      return tier;
    },
    okTitle: '锁仓成功',
    okText: (tier) => `${int(v)} A9 已计入${tier === 'early' ? '头矿仓位（未通关仅止损 5%）' : '普通仓位（未通关止损 10%）'}。封盘前仍可追加或提前解押。`,
    okBtn: '看我的仓位',
  });
}
function openExit() {
  const m = myTotal();
  openSheet(`${shHead('提前解押')}
    <div class="notice yellow">${ico('info', 18)}仅限 24H 锁仓期内 · 封盘后不可解押</div>
    <div class="kv"><span>我的锁仓</span><b>${int(m)} A9</b></div>
    <div class="kv"><span>退回 85%</span><b class="green">${int(m * 0.85)} A9</b></div>
    <div class="kv"><span>扣除 15% 销毁</span><b class="red">${int(m * 0.15)} A9</b></div>
    <div class="kv"><span>网络 Gas</span><b>${SPEC.dualGas} GRAM</b></div>
    <div class="sec-t" style="margin:16px 2px 8px">坚持到结算会怎样</div>
    <div class="ocs">
      <div class="oc oc-win"><small>若通关</small><b data-b="mineWin"></b><span>本金 100% 退回</span></div>
      <div class="oc oc-lose"><small>若未通关</small><b data-b="mineLose"></b><span>比解押多保 ${int(S.my.early * 0.1 + S.my.late * 0.05)} A9</span></div>
    </div>
    <div class="btn-row" style="margin-top:16px"><button class="btn btn-ghost grow" data-act="closeSheet">再想想</button><button class="btn btn-outline-red grow" data-act="exitConfirm">确认解押</button></div>`);
}
function confirmExit() {
  if (phase() !== 'early' && phase() !== 'lock') { closeSheet(); toast('已封盘，无法解押', 'err'); return; }
  const m = myTotal();
  runTx({
    title: '解押确认中', gas: SPEC.dualGas,
    desc: `StakeTicket 执行 EarlyExit：退回 ${int(m * 0.85)} A9，销毁 ${int(m * 0.15)} A9。`,
    onDone() {
      const refund = m * 0.85;
      S.wallet.a9 += refund; S.proto.burned += m * 0.15;
      S.tickets.unshift({ round: S.round.id, status: 'exited', principal: m, refund, settledAt: S.now });
      S.my = { early: 0, late: 0, exited: true };
    },
    okTitle: '已提前解押', okText: `${int(m * 0.85)} A9 已退回钱包，${int(m * 0.15)} A9 已销毁。`,
  });
}

/* ---------- 金库 ---------- */
function doClaim() {
  const amt = vaultClaimable();
  if (amt < 0.0001) return;
  runTx({
    title: '领取确认中', gas: SPEC.claimGas,
    desc: `TicketClaim：领取已解锁的 ${int(amt)} A9（含本金与 20% 秒提）。`,
    onDone() {
      let sum = 0;
      activeTix().forEach((t) => {
        const c = tClaimable(t);
        sum += c; t.paid = (t.paid || 0) + c;
        t.immDone = true; t.linClaimed = tUnlocked(t);
      });
      S.wallet.a9 += sum;
      SFX.coin();
      return sum;
    },
    okTitle: '领取成功', okText: (sum) => `${int(sum)} A9 已到账。剩余奖励继续逐秒解锁，随时回来领。`,
  });
}
function openCashout() {
  openSheet(`${shHead('3 折急提')}
    <div class="notice yellow">${ico('bolt', 18)}只对尚未解锁的部分打 3 折，已解锁部分 100% 到手</div>
    <div class="kv"><span>已解锁（100%）</span><b data-b="coUnlocked"></b></div>
    <div class="kv"><span>未解锁 × 30%</span><b data-b="coPart"></b></div>
    <div class="kv"><span>销毁 70%</span><b class="red" data-b="coBurn"></b></div>
    <div class="kv"><span>网络 Gas</span><b>${SPEC.dualGas} GRAM</b></div>
    <div class="stat" style="margin:12px 0;text-align:center"><small>本次到手</small><b style="font-size:28px" data-b="coNow"></b><span data-b="coWait"></span></div>
    <div class="btn-row"><button class="btn btn-ghost grow" data-act="closeSheet">继续等待</button><button class="btn btn-red grow" data-act="cashoutConfirm">确认急提</button></div>`);
}
function confirmCashout() {
  const c = cashoutCalc();
  runTx({
    title: '急提确认中', gas: SPEC.dualGas,
    desc: `TicketClaim(instantDiscount = true)：秒到 ${int(c.get)} A9，销毁 ${int(c.burn)} A9。`,
    onDone() {
      let get = 0;
      activeTix().forEach((t) => {
        const cl = tClaimable(t), pd = tPending(t);
        const g = cl + pd * SPEC.cashout;
        get += g; t.paid = (t.paid || 0) + g; t.burned = (t.burned || 0) + pd * (1 - SPEC.cashout);
        S.proto.burned += pd * (1 - SPEC.cashout);
        t.immDone = true; t.linClaimed = tLocked(t); t.cashed = true;
      });
      S.wallet.a9 += get;
      SFX.coin();
      return get;
    },
    okTitle: '急提到账', okText: (g) => `${int(g)} A9 已到账，对应票据已结清。`,
  });
}

/* ---------- 宝箱 ---------- */
function openBuy(id) {
  const c = CHESTS.find((x) => x.id === id);
  const ev = c.base + (c.max - c.base) * EV_RATIO;
  openSheet(`${shHead(c.name)}
    <div style="display:grid;place-items:center;padding:6px 0 10px;background:radial-gradient(circle at 50% 70%, ${TIER[id].soft}, transparent 70%);border-radius:20px">${chestSVG(id, 150)}</div>
    <div class="grid2" style="margin:12px 0">
      <div class="stat"><small>保底</small><b>${int(c.base)}</b><span>A9 · 100% 必得</span></div>
      <div class="stat"><small>最高</small><b>${int(c.max)}</b><span>A9 · 加赠 +${fmt((c.max / c.base - 1) * 100, 1)}%</span></div>
    </div>
    <div class="kv"><span>期望到手</span><b>${int(ev)} A9</b></div>
    <div class="kv"><span>宝箱价格</span><b>${fmt(c.price, 2)} GRAM</b></div>
    <div class="kv"><span>配送 Gas</span><b>${SPEC.chestFee} GRAM</b></div>
    <div class="kv"><span>合计支付</span><b style="color:var(--red-ink)">${fmt(c.price + SPEC.chestFee, 2)} GRAM</b></div>
    <div class="fine">保底与加赠合并为一笔 TEP-74 转账直发你的钱包；异常或逾期订单原路退款（扣 0.03 GRAM Gas）。可用 GRAM：<b class="num" data-b="balGram"></b></div>
    <button class="btn btn-red btn-block" data-act="buyConfirm" data-arg="${id}">${coinGram(20)}支付 ${fmt(c.price + SPEC.chestFee, 2)} GRAM 开箱</button>`);
}
function confirmBuy(id) {
  const c = CHESTS.find((x) => x.id === id);
  const total = c.price + SPEC.chestFee;
  if (S.wallet.gram < total) { toast('GRAM 余额不足，可在钱包里领演示水龙头', 'err'); SFX.err(); return; }
  runTx({
    title: '支付确认中', gas: 0,
    desc: `向宝箱商城热钱包支付 ${fmt(total, 2)} GRAM（含 0.06 GRAM 配送 Gas）。`,
    onDone() {
      S.wallet.gram -= total;
      const rb = rollBonus(c);
      const rec = { tier: id, name: c.name, base: c.base, bonus: rb.bonus, crit: rb.tier, label: rb.label };
      S.opened.unshift(rec);
      S.feed.push({ who: '我', tier: id, name: c.name, total: c.base + rb.bonus, crit: rb.tier, label: rb.label });
      S.feedVer += 1;
      return rec;
    },
    after(rec) {
      openTheater({
        tier: rec.tier, title: rec.name.toUpperCase(), base: rec.base, bonus: rec.bonus, crit: rec.crit, label: rec.label,
        note: '保底 + 加赠已合并为一笔转账直发你的钱包',
        onClaim() { S.wallet.a9 += rec.base + rec.bonus; render(); },
      });
    },
  });
}
function claimFree(i) {
  const f = FREE[i];
  if (freeState(i) !== 'ready') return;
  S.free.claimed[f.id] = true;
  S.buckets[1].used += f.reward;
  openTheater({
    tier: f.id, title: '战队任务宝箱', base: f.reward, bonus: 0, crit: 'normal', label: f.name,
    note: i < 2 ? '已入待激活金库 · 你已满足激活条件，自动转入钱包' : '已从推广热钱包直发你的钱包',
    onClaim() { S.wallet.a9 += f.reward; render(); },
  });
}
let theaterCb = null;
function openTheater({ tier, title, base, bonus, crit, label, note, onClaim }) {
  const el = document.createElement('div');
  el.className = 'theater shaking';
  el.style.setProperty('--glow', TIER[tier].glow);
  el.innerHTML = `<div class="rays"></div><div class="th-title">${title}</div>
    <div class="th-chest">${chestSVG(tier, 190)}</div>
    <div class="th-result">
      <span class="th-tag ${crit}">${label}</span>
      <div class="th-amount"><span class="num" data-roll>0</span> <small>A9</small></div>
      <div class="th-split">${bonus > 0 ? `保底 ${int(base)} + 加赠 ${int(bonus)}` : '固定奖励'}</div>
      <div class="th-note">${note}</div>
      <button class="btn btn-white btn-block" data-act="theaterClose">${ico('check', 20, 3)}收下</button>
    </div>
    <div class="th-tap">开启中…</div>`;
  $('#layer').appendChild(el);
  theaterCb = onClaim;
  SFX.tap();
  setTimeout(() => {
    el.classList.remove('shaking'); el.classList.add('opened');
    const tap = el.querySelector('.th-tap'); if (tap) tap.remove();
    SFX.open(); buzz(30);
    for (let k = 0; k < 22; k++) {
      const c = document.createElement('i');
      c.className = 'coinp';
      const a = Math.random() * Math.PI * 2, d = rnd(90, 190);
      c.style.setProperty('--x', Math.cos(a) * d + 'px');
      c.style.setProperty('--y', Math.sin(a) * d - 60 + 'px');
      c.style.setProperty('--r', rnd(-360, 360) + 'deg');
      c.style.animationDelay = rnd(0, 0.15) + 's';
      el.appendChild(c);
    }
  }, 1100);
  setTimeout(() => {
    el.classList.add('revealed');
    const n = el.querySelector('[data-roll]'), total = base + bonus, t0 = performance.now(), dur = 1300;
    const step = (t) => {
      // 前 40% 时间滚到保底，后 60% 缓动滚完加赠
      const k = clamp((t - t0) / dur);
      const v = k < 0.4 ? base * (k / 0.4) : base + bonus * (1 - Math.pow(1 - (k - 0.4) / 0.6, 3));
      n.textContent = int(Math.min(total, Math.max(0, v)));
      if (k < 1) requestAnimationFrame(step);
      else { n.textContent = int(total); SFX.coin(); if (crit === 'jackpot') buzz(60); }
    };
    requestAnimationFrame(step);
  }, 1500);
}
function closeTheater() {
  const el = $('.theater');
  if (el) el.remove();
  if (theaterCb) { theaterCb(); theaterCb = null; }
  toast('已到账钱包', 'ok');
}

/* ---------- 结算结果 ---------- */
function showResult(res) {
  const old = $('.result'); if (old) old.remove();
  const el = document.createElement('div');
  el.className = 'result';
  const ok = res.status === 'success';
  let body = '';
  if (ok) {
    body = res.myReward
      ? `<div class="sub">恭喜！你的奖励已进入金库</div><div class="big" style="color:var(--green-ink)">+${int(res.myReward)} A9</div>
         <div class="kvs"><div class="kv"><span>本金（立即可领）</span><b>${int(res.myPrincipal)} A9</b></div><div class="kv"><span>20% 秒提</span><b>${int(res.myReward * 0.2)} A9</b></div><div class="kv"><span>80% 14 天逐秒解锁</span><b>${int(res.myReward * 0.8)} A9</b></div></div>`
      : `<div class="sub">本关已通关，奖池 ${int(res.dist)} A9 已按份分给锁仓玩家</div><div class="kvs"><div class="kv"><span>下一关滚存</span><b>${int(res.carryNext)} A9</b></div></div>`;
  } else {
    body = res.myRefund
      ? `<div class="sub">永不爆仓 · 已自动止损退本</div><div class="big">${int(res.myRefund)} A9</div>
         <div class="kvs"><div class="kv"><span>已退回钱包</span><b class="green">${int(res.myRefund)} A9</b></div><div class="kv"><span>止损销毁</span><b class="red">${int(res.myLoss)} A9</b></div><div class="kv"><span>滚存进下一关奖池</span><b>${int(res.carryNext)} A9</b></div></div>`
      : `<div class="sub">一半奖池销毁，另一半 ${int(res.carryNext)} A9 滚存进下一关</div>`;
  }
  if (res.predict) body += `<div class="notice ${res.predict.ok ? 'blue' : 'gray'}" style="text-align:left">${ico('eye', 18)}${res.predict.ok ? `预言猜中 · +${int(res.predict.win)} A9 已到账` : '预言未猜中 · 体验金已用完'}</div>`;
  el.innerHTML = `${ok ? '<div class="confetti"></div>' : ''}<div class="result-card">
    <div class="result-badge ${ok ? '' : 'gray'}">${ico(ok ? 'trophy' : 'shield', 42, 2.2)}</div>
    <h2>第 ${res.id} 关 ${ok ? '通关' : '未通关'}</h2>
    <div class="muted small">达标 K 线 ${res.passed} / 12</div>
    ${body}
    <div class="btn-row">${ok && res.myReward ? `<button class="btn btn-ghost grow" data-act="resultClose">稍后</button><button class="btn btn-red grow" data-act="resultVault">去金库</button>` : `<button class="btn btn-red btn-block" data-act="resultClose">${ok ? '知道了' : '下一关再战'}</button>`}</div>
  </div>`;
  $('#layer').appendChild(el);
  if (ok) {
    const cf = el.querySelector('.confetti');
    const cols = ['#E60012', '#0A9BE0', '#FFB400', '#12A150', '#fff'];
    for (let k = 0; k < 60; k++) {
      const i = document.createElement('i');
      i.style.left = rnd(0, 100) + '%';
      i.style.background = cols[k % cols.length];
      i.style.setProperty('--x', rnd(-80, 80) + 'px');
      i.style.setProperty('--r', rnd(-720, 720) + 'deg');
      i.style.setProperty('--d', rnd(1.8, 3.2) + 's');
      i.style.setProperty('--dl', rnd(0, 0.6) + 's');
      cf.appendChild(i);
    }
    SFX.win(); buzz(40);
  } else { SFX.lose(); }
}

/* ---------- 设置 / 规则 / 说明 ---------- */
function openSettings() {
  openSheet(`${shHead('设置')}
    <button class="list-row" data-act="theme"><span class="li">${ico(S.theme === 'dark' ? 'moon' : 'sun', 18)}</span><span class="grow">深色模式<small>暗夜石墨主题</small></span><span class="switch ${S.theme === 'dark' ? 'on' : ''}"></span></button>
    <button class="list-row" data-act="sound"><span class="li">${ico('sound', 18)}</span><span class="grow">音效与震动<small>8-bit 按键提示音</small></span><span class="switch ${S.sound ? 'on' : ''}"></span></button>
    <button class="list-row" data-act="rules"><span class="li">${ico('book', 18)}</span><span class="grow">规则与合约<small>4 步规则 · 分配 · 合约地址</small></span>${ico('chevR', 18)}</button>
    <button class="list-row" data-act="notes"><span class="li">${ico('info', 18)}</span><span class="grow">重构设计说明<small>为什么这样改</small></span>${ico('chevR', 18)}</button>
    ${S.wallet.connected ? `<button class="list-row" data-act="disconnect"><span class="li" style="color:var(--red-ink)">${ico('exit', 18)}</span><span class="grow" style="color:var(--red-ink)">断开钱包</span></button>` : ''}`);
}
function rulesHTML() {
  const p = S.proto;
  const alloc = [['奖励池', 7000000000, 'var(--red)'], ['团队池', 1200000000, 'var(--blue)'], ['推广熔断', 550000000, 'var(--yellow)'], ['其余（流动性 / 商城供应）', 1250000000, 'var(--ink-3)']];
  return `
    <div class="rule"><span class="ri" style="background:var(--red)">${ico('lock', 18)}</span><div><b>1 · 锁仓 24H</b><p>最低 100 A9，1 A9 = 1 份。前 6H 为头矿（未通关仅止损 5%），之后止损 10%，同地址分段记账。锁仓期内可提前解押：退 85%、销毁 15%。</p></div></div>
    <div class="rule"><span class="ri" style="background:var(--graphite)">${ico('chart', 18)}</span><div><b>2 · 冲价 12H</b><p>封盘后禁进禁出。目标价 = 基准价 × 1.30–2.00（本关 ${SPEC.targetMul}×）。12 根 1H K 线中收盘 ≥ 目标价达 8 根即通关。</p></div></div>
    <div class="rule"><span class="ri" style="background:var(--green)">${ico('trophy', 18)}</span><div><b>3 · 通关分奖</b><p>奖池按份均分，单人奖励 ≤ 本金 5×，超额 100% 滚存下一关。本金 100% + 奖励 20% 秒提，80% 分 14 天逐秒解锁；随时可对未解锁部分 3 折急提（30% 到手、70% 销毁）。</p></div></div>
    <div class="rule"><span class="ri" style="background:#5B6270">${ico('shield', 18)}</span><div><b>4 · 未通关自动止损</b><p>永不爆仓：头矿退 95%、普通退 90%。奖池向上取整一半销毁、一半滚存下一关；空轮 100% 滚存零销毁；7 天未结算可无许可中止、100% 退本。</p></div></div>
    <div class="formula">你的奖励 = <b>min(奖池, 全网锁仓 × 5)</b> × 你的锁仓 ÷ 全网锁仓<br>未通关退回 = 头矿仓位 × 95% + 普通仓位 × 90%</div>
    <div class="sec-t">代币分配 · 10,000,000,000 A9（一次铸完 · 铸币权永久弃权）</div>
    <div class="alloc">${alloc.map((a) => `<i style="width:${a[1] / 1e8}%;background:${a[2]}"></i>`).join('')}</div>
    ${alloc.map((a) => `<div class="ct"><span class="row"><i style="width:10px;height:10px;border-radius:3px;background:${a[2]};display:inline-block"></i>${a[0]}</span><code>${int(a[1])} A9</code></div>`).join('')}
    <div class="sec-t">协议实时状态</div>
    <div class="grid2">
      <div class="stat"><small>主奖池剩余</small><b>${int(p.poolRemaining)}</b><span>A9 · 每关基础 700,000,000</span></div>
      <div class="stat"><small>累计销毁</small><b>${int(p.burned)}</b><span>A9</span></div>
      <div class="stat"><small>待滚存</small><b>${int(p.carry)}</b><span>A9 · 计入下一关</span></div>
      <div class="stat"><small>通关场次</small><b>${p.success} / ${p.rounds.length}</b><span>已结算关卡</span></div>
    </div>
    <div class="sec-t">4 个合约 · 零管理员铸币</div>
    ${[['JettonMaster', 'TEP-74 标准 · 已弃权'], ['JettonWallet', 'TEP-74 标准'], ['RoundController', '4 态状态机 · 单笔结算'], ['StakeTicket', '单用户单关票据']].map(([n, d]) => `<div class="ct"><span><b>${n}</b><br><span class="muted small">${d}</span></span><code>EQ…演示占位</code></div>`).join('')}`;
}
function openRules() { openSheet(`${shHead('规则与合约')}${rulesHTML()}`); }
function notesHTML() {
  const N = [
    ['一关一循环', '把原来的 广场 / 闯关 / 战队 / 我的 + 预热 / 预言 / 空投 / 领币 等十余个入口，收敛为合约生命周期的四个环节：冲关（参与）→ 金库（兑现）→ 宝箱（入金）→ 战队（裂变）。'],
    ['阶段色即操作', '关卡主卡随阶段变色：红 = 可锁仓，黑 = 封盘冲价，绿 = 通关，灰 = 止损。用户扫一眼就知道现在能做什么，主按钮只有一个。'],
    ['双结局预演', '每次锁仓 / 解押前同时展示「通关得多少」与「未通关退多少」，全部由合约公式实时计算（5× 封顶、头矿 5% / 普通 10% 止损），不做任何夸大。'],
    ['12 面旗的赛程', '12 根 1H K 线做成 12 面旗，实时提示「还需 N 面 / 还可失误 N 根 / 已锁定通关」，把 12 小时等待变成可追的比赛，同时给预言擂台提供观看理由。'],
    ['逐秒跳动的金库', '14 天线性解锁做成实时增长数字，并用急提价值曲线（30% → 100%，每天 +5%）解释 3 折急提，让它成为可理解的选择，而不是惩罚。'],
    ['宝箱全透明', '公开 75 / 20 / 5 三段加赠概率、期望到手与每 GRAM 单价，档位越高单价越优，用透明代替刺激。'],
    ['战队任务化', '5 阶免费任务宝箱、两档返佣、每关空投合并进战队页，推广额度用熔断账本实时展示余量。'],
  ];
  return `<h2>重构设计说明</h2>
    <div class="lead">基于 v17.0 涨价解锁合约与 v17.1 宝箱直发业务重新设计信息架构与交互。合约规则零改动，界面全部重做。</div>
    ${N.map((n, i) => `<div class="note"><span class="n">${i + 1}</span><div><b>${n[0]}</b><p>${n[1]}</p></div></div>`).join('')}
    <h3>业务建议（不改合约）</h3>
    <ul>
      <li>头矿倒计时作为唯一主 CTA：5% 与 10% 止损的差异是最强、最诚实的转化理由。</li>
      <li>未通关时强调「一半奖池滚存，下一关奖池更大」，把失败变成回流理由。</li>
      <li>预言擂台只在封盘后开放，给没锁仓的人一个围观和拉新的场景。</li>
      <li>空投与锁仓量无关（等权），作为新手最低门槛的参与激励。</li>
    </ul>
    <h3>如何体验</h3>
    <ul>
      <li>左侧时间机器可切换 8 个场景、加速时间、干预行情。</li>
      <li>所有数据均为本地模拟，不连接网络、不涉及真实资金。</li>
    </ul>`;
}

/* ---------- 控制台 ---------- */
function consoleHTML() {
  const sp = [[0, '暂停'], [1, '1×'], [60, '60×'], [600, '600×'], [3600, '3600×']];
  const r = S.round;
  return `<div class="con-h"><span class="logo sm">A9</span><div><b>演示控制台</b><small>时间机器 · 本地模拟</small></div></div>
    <div class="con-clock"><small>模拟时间</small><b data-b="simClock"></b><span data-b="simPhase"></span></div>
    <div class="con-sec"><h4>时间流速</h4><div class="seg-btns">${sp.map(([v, l]) => `<button class="${S.speed === v ? 'on' : ''}" data-act="speed" data-arg="${v}">${l}</button>`).join('')}</div></div>
    <div class="con-sec"><h4>快进</h4><div class="con-grid">
      <button class="con-btn" data-act="skip" data-arg="600">+10 分钟</button>
      <button class="con-btn" data-act="skip" data-arg="3600">+1 小时</button>
      <button class="con-btn" data-act="skip" data-arg="21600">+6 小时</button>
      <button class="con-btn" data-act="skipPhase">跳到下一阶段</button>
      <button class="con-btn full" data-act="skip" data-arg="${D}">+1 天（观察金库解锁）</button>
    </div></div>
    <div class="con-sec"><h4>场景</h4><div class="con-grid">${SCENES.map(([k, l, s]) => `<button class="con-btn ${S.scene === k ? 'on' : ''}" data-act="scene" data-arg="${k}">${l}<small>${s}</small></button>`).join('')}</div></div>
    <div class="con-sec"><h4>行情干预</h4><div class="con-grid">
      <button class="con-btn" data-act="nudge" data-arg="up">拉升 +6%</button>
      <button class="con-btn" data-act="nudge" data-arg="down">砸盘 -6%</button>
    </div>
    <div class="seg-btns" style="grid-template-columns:repeat(3,1fr);margin-top:6px">${[[1.05, '顺风'], [1, '中性'], [0.96, '逆风']].map(([v, l]) => `<button class="${Math.abs(r.bias - v) < 1e-6 ? 'on' : ''}" data-act="bias" data-arg="${v}">${l}</button>`).join('')}</div></div>
    <div class="con-sec"><h4>社交与资金</h4><div class="con-grid">
      <button class="con-btn" data-act="assist">好友助力 +1</button>
      <button class="con-btn" data-act="friendBuy">好友购箱<small>+3 助力 · +返佣</small></button>
      <button class="con-btn" data-act="tgJoin">TG 群 +25 人</button>
      <button class="con-btn" data-act="faucet">领演示币</button>
    </div></div>
    <button class="con-btn full" style="width:100%" data-act="scene" data-arg="${S.scene || 'early'}">${ico('refresh', 14)} 重置当前场景</button>`;
}
function renderConsole() {
  const el = $('#console');
  el.innerHTML = consoleHTML();
  const sh = $('.sheet .con-in');
  if (sh) sh.innerHTML = consoleHTML();
  updateLive();
}

/* ========== 交互分发 ========== */
const ACT = {
  tab(k) { if (S.tab === k) { $('#view').scrollTo({ top: 0, behavior: 'smooth' }); return; } S.tab = k; render(true); },
  wallet() { S.wallet.connected ? openWallet() : openConnect(); },
  connect(n) { S.wallet.connected = true; S.wallet.name = n; closeSheet(); render(); toast(`${n} 已连接`, 'ok'); SFX.ok(); },
  disconnect() { S.wallet.connected = false; closeSheet(); render(); toast('钱包已断开'); },
  faucet() { S.wallet.gram += 50; S.wallet.a9 += 20000; render(); toast('+50 GRAM · +20,000 A9（演示）', 'ok'); SFX.coin(); },
  settings: openSettings,
  theme() { S.theme = S.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = S.theme; localStorage.setItem('a9q_theme', S.theme); openSettings(); },
  sound() { S.sound = !S.sound; openSettings(); },
  rules: openRules,
  notes() { openSheet(`${shHead('')}<div class="notes-in">${notesHTML()}</div>`); },
  stake: openStake,
  stakeChip(v) { setStake(v === 'max' ? S.wallet.a9 : Number(v)); },
  stakeConfirm: confirmStake,
  exit: openExit,
  exitConfirm: confirmExit,
  predict(side) {
    if (S.predict || phase() !== 'push') return;
    const share = side === 'yes' ? predShare() : 1 - predShare();
    S.predict = { pick: side, stake: 500, mult: Math.min(6, 0.97 / share) };
    S.buckets[2].used += 500;
    render(); toast('预言已提交 · 结算后自动派奖', 'ok'); SFX.ok();
  },
  claim: doClaim,
  cashout: openCashout,
  cashoutConfirm: confirmCashout,
  buyChest(id) { if (!S.wallet.connected) { openConnect(); return; } openBuy(id); },
  buyConfirm: confirmBuy,
  freeChest(i) { if (!S.wallet.connected) { openConnect(); return; } claimFree(Number(i)); },
  theaterClose: closeTheater,
  resultClose() { const el = $('.result'); if (el) el.remove(); },
  resultVault() { const el = $('.result'); if (el) el.remove(); S.tab = 'vault'; render(true); },
  copyInvite() {
    const txt = `t.me/A9QuestBot?start=${S.team.code}`;
    try { navigator.clipboard && navigator.clipboard.writeText(txt); } catch (e) { /* 忽略 */ }
    toast('邀请链接已复制', 'ok');
  },
  shareInvite() { toast('已唤起 Telegram 分享（演示）'); },
  closeSheet() { closeSheet(); },
  openConsole() { openSheet(`${shHead('演示控制台')}<div class="con-in">${consoleHTML()}</div>`); },
  // 控制台
  speed(v) { S.speed = Number(v); renderConsole(); },
  skip(sec) { advance(Number(sec)); render(); toast(`已快进 ${Number(sec) >= D ? '1 天' : Number(sec) >= H ? Number(sec) / H + ' 小时' : Number(sec) / 60 + ' 分钟'}`); },
  skipPhase() {
    const r = S.round, T = rt(r), ph = phase();
    const target = { early: T.earlyEnd, lock: T.close, push: T.end, settled: r.nextOpenAt }[ph];
    advance(Math.max(1, target - S.now + 1));
    render();
  },
  scene(k) { loadScene(k); toast('场景已切换', 'ok'); },
  nudge(dir) {
    const r = S.round; if (r.status !== 'active') return;
    const k = dir === 'up' ? 1.06 : 1 / 1.06;
    r.nudge *= k; r.price *= k;
    updateLive(); toast(dir === 'up' ? '行情拉升 +6%' : '行情回落 -6%');
  },
  bias(v) { S.round.bias = Number(v); renderConsole(); },
  assist() { S.free.assists += 1; render(); toast('好友助力 +1', 'ok'); },
  friendBuy() {
    S.free.assists += 3; S.free.volume += 9.99; S.team.chestRebate += 1140; S.wallet.a9 += 1140;
    S.team.friends.unshift({ n: '新朋友', s: '购黄金宝箱 · 19,000 A9', r: 1140, c: '#00B5AD' });
    render(); toast('好友购箱：+3 助力 · 返佣 +1,140 A9', 'ok'); SFX.coin();
  },
  tgJoin() { S.free.tg += 25; render(); toast('TG 群人数 +25', 'ok'); },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const f = ACT[el.dataset.act];
  if (!f) return;
  if (!['closeSheet'].includes(el.dataset.act)) { SFX.tap(); buzz(6); }
  f(el.dataset.arg, el);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if ($('.result')) ACT.resultClose(); else closeSheet(); }
});

/* ========== 启动 ========== */
function boot() {
  loadScene('early');
  $('#notes').innerHTML = notesHTML();
  let last = performance.now();
  setInterval(() => {
    const t = performance.now(), dt = (t - last) / 1000;
    last = t;
    if (S.speed > 0) advance(dt * S.speed);
    updateLive();
    const sb = $('#sbClock'); if (sb) sb.textContent = B.sbClock();
  }, 250);
  setInterval(() => {
    S.feed.push(genFeed()); if (S.feed.length > 30) S.feed.shift();
    S.feedVer += 1;
  }, 4500);
}
boot();

// A9 任天堂实体通行卡 / 收藏通行证海报生成器（运行时动态合成战绩数据与二维码）
import { store } from './store.js';
import { L } from './i18n.js';
import { stageLabel } from './pages/wealthverse.js';
import qrcode from './vendor/qrcode.js';
import { config } from './config.js';
import { buildTmaDeepLink, getShareRef, webShareOrigin } from './share.js';

function finiteNumOrNull(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function fmtPosterNum(val) {
  const n = finiteNumOrNull(val);
  if (n === null) return '—';
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function drawQrMatrix(ctx, x, y, size, startParam) {
  const targetUrl = buildTmaDeepLink(startParam);
  const code = qrcode(0, 'M');
  code.addData(targetUrl);
  code.make();
  const count = code.getModuleCount();
  const pad = 10;
  const inner = size - pad * 2;
  const step = inner / count;

  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, 14);
  ctx.fill();
  ctx.strokeStyle = '#D5DAE6';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = '#141720';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (code.isDark(row, col)) {
        ctx.fillRect(
          x + pad + col * step,
          y + pad + row * step,
          Math.ceil(step),
          Math.ceil(step),
        );
      }
    }
  }
}

function drawVerticalBarcode(ctx, x, y, width, height, seed = 'A9PASS') {
  const s = String(seed || 'A9PASS');
  ctx.fillStyle = '#141720';
  let curY = y;
  let i = 0;
  while (curY < y + height - 3) {
    const code = s.charCodeAt(i % s.length) + i * 11;
    const h = (code % 3) === 0 ? 5 : (code % 2) === 0 ? 3 : 2;
    ctx.fillRect(x, curY, width, Math.min(h, y + height - curY));
    curY += h + 3;
    i += 1;
  }
}

function drawPerforationLine(ctx, cardX, cardW, y, bgColor) {
  ctx.save();
  ctx.strokeStyle = '#D5DAE6';
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 6]);
  ctx.beginPath();
  ctx.moveTo(cardX + 18, y);
  ctx.lineTo(cardX + cardW - 18, y);
  ctx.stroke();
  ctx.restore();

  // 左右实体票根半圆切口
  ctx.fillStyle = bgColor;
  ctx.beginPath();
  ctx.arc(cardX, y, 14, -Math.PI / 2, Math.PI / 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cardX + cardW, y, 14, Math.PI / 2, (Math.PI * 3) / 2);
  ctx.fill();

  ctx.strokeStyle = '#C9CFD9';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cardX, y, 14, -Math.PI / 2, Math.PI / 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cardX + cardW, y, 14, Math.PI / 2, (Math.PI * 3) / 2);
  ctx.stroke();
}

/**
 * 任天堂实体通行卡 / SBT 收藏通行证统一画布引擎
 */
function paintQuestCardPoster(canvas, {
  headerTone = 'green', // 'green' | 'red'
  serialTag = 'SBT PASS',
  title = '',
  subtitle = '',
  badgeText = '',
  metrics = [], // [{ label, value, tone?: 'green'|'gold'|'ink' }]
  progress = null, // { label, rightText, pct, thresholdPct? }
  serialCode = '',
  param = 'round',
  tall = false,
} = {}) {
  if (!canvas) return;
  const width = 720;
  const height = tall ? 1280 : 960;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const bg = '#EEF1F5';
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const cardX = 32;
  const cardY = 28;
  const cardW = width - 64;
  const cardH = height - 64;

  // 实体通行卡底影厚度
  ctx.fillStyle = '#C3C9D6';
  ctx.beginPath();
  ctx.roundRect(cardX, cardY + 10, cardW, cardH, 32);
  ctx.fill();

  // 纯白实体卡身
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, 32);
  ctx.fill();
  ctx.strokeStyle = '#C9CFD9';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // 顶部实心实体通行卡色条（任天堂绿 / 任天堂红）
  const isGreen = headerTone === 'green';
  const topColor = isGreen ? '#00A859' : '#E60012';
  const topDark = isGreen ? '#00743D' : '#9E000C';
  const headerH = 88;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, headerH, [32, 32, 0, 0]);
  ctx.clip();
  ctx.fillStyle = topColor;
  ctx.fillRect(cardX, cardY, cardW, headerH);
  // 左侧实体通行卡防滑压纹
  ctx.fillStyle = 'rgba(255,255,255,0.22)';
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.roundRect(cardX + 24 + i * 9, cardY + 26, 4, 36, 2);
    ctx.fill();
  }
  ctx.fillStyle = topDark;
  ctx.fillRect(cardX, cardY + headerH - 5, cardW, 5);
  ctx.restore();

  // 顶栏 A9 徽标与编号
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.roundRect(cardX + 60, cardY + 22, 62, 42, 11);
  ctx.fill();
  ctx.fillStyle = topColor;
  ctx.font = '900 24px Rubik, sans-serif';
  ctx.fillText('A9', cardX + 74, cardY + 51);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '900 22px Rubik, sans-serif';
  ctx.fillText(serialTag, cardX + 136, cardY + 51, 310);

  // 右侧 DEMO / ON-CHAIN 实体胶囊
  const modeLabel = config.isDemo ? 'DEMO' : 'ON-CHAIN';
  ctx.fillStyle = config.isDemo ? 'rgba(255,255,255,0.24)' : '#141720';
  ctx.beginPath();
  ctx.roundRect(cardX + cardW - 148, cardY + 25, 124, 36, 18);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 18px Rubik, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(modeLabel, cardX + cardW - 86, cardY + 49);
  ctx.textAlign = 'left';

  // 标题区
  const titleY = cardY + headerH + 46;
  ctx.fillStyle = '#141720';
  ctx.font = '900 38px Rubik, sans-serif';
  ctx.fillText(title, cardX + 28, titleY, cardW - 180);

  if (subtitle) {
    ctx.fillStyle = '#52596B';
    ctx.font = '700 20px Rubik, sans-serif';
    ctx.fillText(subtitle, cardX + 28, titleY + 30, cardW - 56);
  }

  // 右上角权重/状态实体贴纸
  if (badgeText) {
    const bw = 148;
    const bx = cardX + cardW - bw - 26;
    const by = cardY + headerH + 18;
    ctx.fillStyle = '#FDF6E3';
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, 40, 12);
    ctx.fill();
    ctx.strokeStyle = '#E5A000';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#8C5C00';
    ctx.font = '900 19px Rubik, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(badgeText, bx + bw / 2, by + 27);
    ctx.textAlign = 'left';
  }

  // 中央 A9 官方代币品牌徽章舞台
  const stageX = cardX + 28;
  const stageY = titleY + (subtitle ? 48 : 22);
  const stageW = cardW - 56;
  const stageH = tall ? 430 : 284;

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(stageX, stageY, stageW, stageH, 24);
  ctx.clip();
  ctx.fillStyle = isGreen ? '#EDF8F2' : '#F4F6FA';
  ctx.fillRect(stageX, stageY, stageW, stageH);

  // 柔和任天堂放射光线底纹
  const cx = stageX + stageW / 2;
  const cy = stageY + stageH * 0.5;
  ctx.fillStyle = isGreen ? 'rgba(0, 168, 89, 0.08)' : 'rgba(230, 0, 18, 0.06)';
  for (let i = 0; i < 12; i++) {
    const a1 = (i * Math.PI) / 6;
    const a2 = a1 + Math.PI / 14;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, stageW * 0.72, a1, a2);
    ctx.closePath();
    ctx.fill();
  }

  // 中心圆形实体徽章底托
  const coinR = tall ? 112 : 84;
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(cx, cy + 4, coinR + 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = isGreen ? 'rgba(0, 168, 89, 0.30)' : 'rgba(230, 0, 18, 0.24)';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();

  ctx.strokeStyle = isGreen ? 'rgba(0, 168, 89, 0.28)' : '#DCE0EA';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(stageX, stageY, stageW, stageH, 24);
  ctx.stroke();

  // 左上角协议标牌
  const brandTag = L('A9 · TON 涨价解锁', 'A9 · TON Price-Unlock');
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.roundRect(stageX + 14, stageY + 14, 218, 34, 10);
  ctx.fill();
  ctx.strokeStyle = '#DCE0EA';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = '#141720';
  ctx.font = '800 15px Rubik, sans-serif';
  ctx.fillText(brandTag, stageX + 26, stageY + 37, 194);

  // 票根打孔分割线
  const perfY = stageY + stageH + 26;
  drawPerforationLine(ctx, cardX, cardW, perfY, bg);

  // 核心战绩指标区（3 列实体数据卡）
  let cursorY = perfY + 22;
  if (metrics.length > 0) {
    const cols = metrics.length;
    const gap = 12;
    const tileW = (stageW - gap * (cols - 1)) / cols;
    const tileH = tall ? 112 : 94;
    metrics.forEach((m, idx) => {
      const tx = stageX + idx * (tileW + gap);
      const isG = m.tone === 'green';
      const isGold = m.tone === 'gold';
      ctx.fillStyle = isG ? '#E7F8EF' : isGold ? '#FDF6E3' : '#F3F4F7';
      ctx.beginPath();
      ctx.roundRect(tx, cursorY, tileW, tileH, 16);
      ctx.fill();
      ctx.strokeStyle = isG ? 'rgba(0,168,89,0.34)' : isGold ? 'rgba(229,160,0,0.34)' : '#DCE0EA';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = isG ? '#006B38' : isGold ? '#8C5C00' : '#7B8396';
      ctx.font = '800 16px Rubik, sans-serif';
      ctx.fillText(m.label, tx + 14, cursorY + 30, tileW - 24);

      ctx.fillStyle = isG ? '#00A859' : isGold ? '#8C5C00' : '#141720';
      ctx.font = '900 24px Rubik, monospace';
      ctx.fillText(m.value, tx + 14, cursorY + (tall ? 78 : 68), tileW - 24);
    });
    cursorY += tileH + 18;
  }

  // 24H 进度条（可选）
  if (progress) {
    ctx.fillStyle = '#52596B';
    ctx.font = '800 17px Rubik, sans-serif';
    ctx.fillText(progress.label, stageX, cursorY + 14);
    ctx.fillStyle = '#00A859';
    ctx.font = '900 17px Rubik, monospace';
    ctx.textAlign = 'right';
    ctx.fillText(progress.rightText, stageX + stageW, cursorY + 14);
    ctx.textAlign = 'left';

    const barY = cursorY + 24;
    const barH = 14;
    ctx.fillStyle = '#EAECEF';
    ctx.beginPath();
    ctx.roundRect(stageX, barY, stageW, barH, 7);
    ctx.fill();
    const fillW = Math.max(12, Math.round((stageW * Math.max(0, Math.min(100, progress.pct))) / 100));
    ctx.fillStyle = '#00A859';
    ctx.beginPath();
    ctx.roundRect(stageX, barY, fillW, barH, 7);
    ctx.fill();
    if (progress.thresholdPct) {
      const markX = stageX + Math.round((stageW * progress.thresholdPct) / 100);
      ctx.fillStyle = '#E60012';
      ctx.fillRect(markX - 2, barY - 3, 4, barH + 6);
    }
    cursorY += 54;
  }

  // 底部紧凑通栏 QR 票根底条
  const stubH = 148;
  const stubY = cardY + cardH - stubH - 22;
  ctx.fillStyle = '#F3F4F7';
  ctx.beginPath();
  ctx.roundRect(stageX, stubY, stageW, stubH, 20);
  ctx.fill();
  ctx.strokeStyle = '#DCE0EA';
  ctx.lineWidth = 2;
  ctx.stroke();

  const qrSize = 120;
  drawQrMatrix(ctx, stageX + 14, stubY + 14, qrSize, param);

  const textX = stageX + qrSize + 30;
  if (serialCode) {
    ctx.fillStyle = '#141720';
    ctx.font = '900 20px Rubik, monospace';
    ctx.fillText(serialCode, textX, stubY + 46, stageW - qrSize - 86);
  }
  ctx.fillStyle = '#00A859';
  ctx.font = '900 22px Rubik, sans-serif';
  ctx.fillText(L('扫码进入广场', 'Scan to Enter Plaza'), textX, stubY + 84, stageW - qrSize - 86);
  ctx.fillStyle = '#7B8396';
  ctx.font = '700 17px Rubik, monospace';
  ctx.fillText('A9 PROTOCOL v17.0 · TON', textX, stubY + 116, stageW - qrSize - 86);

  // 右侧装饰防伪竖条码
  drawVerticalBarcode(ctx, stageX + stageW - 34, stubY + 22, 18, stubH - 44, serialCode || param);

  // 异步绘制 A9 官方代币徽章（使用 assets/token/，零角色素材依赖）
  const tokenImg = new Image();
  tokenImg.onload = () => {
    if (canvas.posterScene !== tokenImg) return;
    const size = tall ? 210 : 156;
    ctx.drawImage(tokenImg, cx - size / 2, cy + 4 - size / 2, size, size);
  };
  canvas.posterScene = tokenImg;
  tokenImg.src = './assets/token/a9-token-2048.png';
}

export function renderReferralPoster(canvas) {
  const { team } = store.state;
  const ref = getShareRef();
  const teamPrefix = team.id && /^(?:G|T|TM|TEAM)-/i.test(team.id) ? `${team.id}_` : '';
  paintQuestCardPoster(canvas, {
    headerTone: 'green',
    serialTag: 'A9 SQUAD PASS · v17.0',
    title: L('战队邀请函 · 涨价解锁', 'Squad Invite · Price-Unlock'),
    subtitle: L('24H 锁仓 → 12H 冲价 · 永不爆仓 · 头矿 6H 5% 止损', '24H Lock → 12H Push · No Liquidation · First 6H 5% SL'),
    badgeText: L('通关返佣冲关卡', 'PASS REFERRAL CARDS'),
    metrics: [
      { label: L('好友通关返佣', 'Pass Referral Reward'), value: L('冲关卡', 'Quest Cards'), tone: 'green' },
      { label: L('最低锁仓门槛', 'Min Lock'), value: '100 A9', tone: 'gold' },
      { label: L('单轮封顶倍率', 'Round Cap'), value: '5×', tone: 'ink' },
    ],
    serialCode: team?.name ? String(team.name) : 'A9 SQUAD INVITE',
    param: `invite_${teamPrefix}${ref}`,
    tall: false,
  });
}

export function renderProofFlexPoster(canvas, certInput) {
  const cert = certInput || store.state.certificates[0];
  const r = store.state.round || {};
  const isSettled = cert?.status === 'settled';
  const passed = finiteNumOrNull(r.qualifiedCandles) ?? 0;
  const confirmed = finiteNumOrNull(r.candlesSeen) ?? passed;
  const required = Number(r.minQualifiedCandles) || 8;
  const totalSlots = Number(r.protocolConfig?.candleCount) || 12;

  paintQuestCardPoster(canvas, {
    headerTone: isSettled ? 'green' : 'red',
    serialTag: cert ? `SBT PASS · R${String(cert.round).padStart(2, '0')}` : 'SBT PASS',
    title: L('涨价解锁凭证', 'Price-Unlock Pass'),
    subtitle: cert
      ? L(`第 ${cert.round} 轮 · ${isSettled ? '已通关结算' : '12H 冲价进行中'}`, `Round #${cert.round} · ${isSettled ? 'Settled' : '12H Pushing'}`)
      : L('暂无已核验凭证', 'No verified ticket'),
    badgeText: 'A9 v17.0 · 5% SL',
    metrics: cert
      ? [
          { label: L('锁仓本金', 'Locked'), value: `${fmtPosterNum(cert.stakeTon)} A9`, tone: 'ink' },
          { label: L('头矿/止损', 'Stop-Loss'), value: '5% / 10%', tone: 'gold' },
          { label: isSettled ? L('实际奖金', 'Confirmed') : L('预计奖金', 'Est. Reward'), value: `+${fmtPosterNum(cert.estRewardA9)} A9`, tone: 'green' },
        ]
      : [],
    progress: cert
      ? {
          label: L(`12H 冲价进度（已确认 ${confirmed}/${totalSlots}）`, `12H Push (${confirmed}/${totalSlots} confirmed)`),
          rightText: `${passed} / ${required} ${L('达标', 'PASS')}`,
          pct: Math.round((passed / totalSlots) * 100),
          thresholdPct: Math.round((required / totalSlots) * 100),
        }
      : null,
    serialCode: cert ? `#${cert.id}` : 'A9-QUEST-PASS',
    param: cert ? 'proof_' + cert.id : 'round_' + (r.currentRound || 1),
    tall: false,
  });
}

export function renderStoryPoster(canvas, payload = {}) {
  const r = store.state.round || {};
  const cert = store.state.certificates.find((c) => c.id === payload.certId) || store.state.certificates[0] || null;
  const id = payload.roundId ?? cert?.round ?? r.currentRound;
  const same = Boolean(id) && id === r.currentRound;
  const passed = same ? (finiteNumOrNull(r.qualifiedCandles) ?? 0) : 0;
  const confirmed = same ? (finiteNumOrNull(r.candlesSeen) ?? passed) : 0;
  const required = Number(r.minQualifiedCandles) || 8;
  const totalSlots = Number(r.protocolConfig?.candleCount) || 12;

  paintQuestCardPoster(canvas, {
    headerTone: r.stage === 'settlement_burn' ? 'red' : 'green',
    serialTag: id ? `A9 STORY · R${String(id).padStart(2, '0')}` : 'A9 STORY',
    title: L('12H 冲价战报', '12H Push Report'),
    subtitle: same ? stageLabel(r.stage) : L('涨价解锁 · 12H 冲价挑战', 'Price-Unlock · 12H Push'),
    badgeText: `${passed}/${required} PASS`,
    metrics: cert
      ? [
          { label: L('锁仓本金', 'Locked'), value: `${fmtPosterNum(cert.stakeTon)} A9`, tone: 'ink' },
          { label: L('止损保护', 'Stop-Loss'), value: '5% / 10%', tone: 'gold' },
          { label: L('预计奖金', 'Est. Reward'), value: `+${fmtPosterNum(cert.estRewardA9)} A9`, tone: 'green' },
        ]
      : [
          { label: L('当前轮次', 'Round'), value: id ? `#${id}` : '—', tone: 'ink' },
          { label: L('冲价进度', 'Qualified'), value: `${passed}/${required}`, tone: 'green' },
          { label: L('封顶倍率', 'Cap'), value: '5×', tone: 'gold' },
        ],
    progress: {
      label: L(`12H 冲价进度（已确认 ${confirmed}/${totalSlots}）`, `12H Push (${confirmed}/${totalSlots} confirmed)`),
      rightText: `${passed} / ${required} ${L('达标', 'PASS')}`,
      pct: Math.round((passed / totalSlots) * 100),
      thresholdPct: Math.round((required / totalSlots) * 100),
    },
    serialCode: cert ? `#${cert.id}` : (id ? `A9-ROUND-${id}` : 'A9-PROTOCOL'),
    param: cert ? 'proof_' + cert.id : (id ? 'round_' + id : 'round'),
    tall: true,
  });
}

/**
 * 3 套裂变场景化海报（① 冲价喊单卡 / ② 开箱喜报卡 / ③ 通关盈利卡）
 * 严格遵循 Live 缺值护栏：价格、距目标价涨幅、奖池等字段为 null 时严禁展示演示数值，仅展示「待核验 / Pending」。
 */
export function renderScenarioPoster(canvas, scenario = 'push', extra = {}) {
  const r = store.state.round || {};
  const team = store.state.team || {};
  const ref = getShareRef();
  const teamPrefix = team.id && /^(?:G|T|TM|TEAM)-/i.test(team.id) ? `${team.id}_` : '';
  const pendingTxt = L('待核验', 'Pending');

  const roundNum = r.currentRound ?? null;
  const required = Number(r.minQualifiedCandles) || 8;
  const totalSlots = Number(r.protocolConfig?.candleCount ?? r.candleCount) || 12;
  const passed = finiteNumOrNull(r.qualifiedCandles);
  const confirmed = finiteNumOrNull(r.candlesSeen) ?? passed;

  const targetPriceRaw = finiteNumOrNull(r.targetPrice);
  const targetPrice = targetPriceRaw !== null && targetPriceRaw > 0 ? targetPriceRaw : null;
  const rawCurPrice = r.priceValid !== false ? (r.livePrice ?? r.twap24h) : null;
  const curPriceRaw = finiteNumOrNull(rawCurPrice);
  const curPrice = curPriceRaw !== null && curPriceRaw > 0 ? curPriceRaw : null;
  const gapPct = (targetPrice !== null && curPrice !== null)
    ? (((targetPrice - curPrice) / curPrice) * 100)
    : null;
  const gapStr = gapPct === null
    ? pendingTxt
    : gapPct <= 0
      ? `+${Math.abs(gapPct).toFixed(1)}%`
      : `+${gapPct.toFixed(1)}%`;
  const poolStr = (r.rewardBudgetA9 !== null && r.rewardBudgetA9 !== undefined && Number.isFinite(Number(r.rewardBudgetA9)))
    ? `${fmtPosterNum(r.rewardBudgetA9)} A9`
    : pendingTxt;

  if (scenario === 'chest') {
    const latestRec = Array.isArray(store.state.market?.records) && store.state.market.records.length > 0
      ? store.state.market.records[0]
      : null;
    const totalA9 = extra.totalA9 ?? (config.isDemo ? (latestRec?.totalA9 ?? latestRec?.a9 ?? null) : null);
    const baseA9 = extra.baseA9 ?? (config.isDemo ? (latestRec?.baseA9 ?? null) : null);
    const bonusA9 = extra.bonusA9 ?? (config.isDemo ? (latestRec?.bonusA9 ?? null) : null);

    paintQuestCardPoster(canvas, {
      headerTone: 'green',
      serialTag: 'A9 CHEST · DIRECT PAYOUT',
      title: L('开箱喜报 · 合并直发钱包', 'Unboxing · Direct to Wallet'),
      subtitle: L('6 档纯随机开箱 · 0.99 GRAM 起 · 买完直通头矿 6H', '6-Tier Random Chest · From 0.99 GRAM · Straight to First 6H'),
      badgeText: L('直推返佣冲关卡', 'REFERRAL CARDS'),
      metrics: [
        { label: L('本箱到账', 'Total Got'), value: totalA9 !== null ? `${fmtPosterNum(totalA9)} A9` : L('1,500–1,300,000 A9', '1,500–1,300,000 A9'), tone: 'green' },
        { label: L('保底 / 加赠', 'Base / Bonus'), value: (baseA9 !== null && bonusA9 !== null) ? `${fmtPosterNum(baseA9)}+${fmtPosterNum(bonusA9)}` : L('最高 +66.7%', 'Up to +66.7%'), tone: 'gold' },
        { label: L('起投门槛', 'Entry'), value: '0.99 GRAM', tone: 'ink' },
      ],
      serialCode: team?.name ? String(team.name) : 'A9 CHEST MALL',
      param: `market_${teamPrefix}${ref}`,
      tall: false,
    });
    return;
  }

  if (scenario === 'win') {
    const cert = extra.cert || store.state.certificates?.[0] || null;
    const hasCert = Boolean(cert && finiteNumOrNull(cert.stakeTon) !== null);
    const estVal = hasCert && finiteNumOrNull(cert.estRewardA9) !== null ? `+${fmtPosterNum(cert.estRewardA9)} A9` : pendingTxt;
    paintQuestCardPoster(canvas, {
      headerTone: 'green',
      serialTag: roundNum ? `A9 PASS · R${String(roundNum).padStart(2, '0')}` : 'A9 PASS',
      title: L('通关盈利卡 · 涨价解锁', 'Round Pass · Price-Unlock'),
      subtitle: L('20% 秒提 + 14 天逐秒解锁 · 永不爆仓，自动止损', '20% Instant + 14D Per-Second Unlock · No Liquidation'),
      badgeText: L('封顶 5× 收益', 'UP TO 5×'),
      metrics: [
        { label: L('锁仓本金', 'Locked'), value: hasCert ? `${fmtPosterNum(cert.stakeTon)} A9` : pendingTxt, tone: 'ink' },
        { label: L('通关奖金', 'Prize'), value: estVal, tone: 'green' },
        { label: L('头矿止损', 'First 6H SL'), value: '5% / 95%退', tone: 'gold' },
      ],
      progress: passed !== null
        ? {
            label: L(`12H 冲价进度（已确认 ${confirmed ?? passed}/${totalSlots}）`, `12H Push (${confirmed ?? passed}/${totalSlots} confirmed)`),
            rightText: `${passed} / ${required} ${L('达标', 'PASS')}`,
            pct: Math.round((passed / totalSlots) * 100),
            thresholdPct: Math.round((required / totalSlots) * 100),
          }
        : null,
      serialCode: cert ? `#${cert.id}` : (team?.name ? String(team.name) : 'A9 PRICE-UNLOCK'),
      param: `invite_${teamPrefix}${ref}`,
      tall: false,
    });
    return;
  }

  // Default: 'push' 冲价喊单卡
  paintQuestCardPoster(canvas, {
    headerTone: 'red',
    serialTag: roundNum ? `A9 12H PUSH · R${String(roundNum).padStart(2, '0')}` : 'A9 12H PUSH',
    title: L('冲价喊单卡 · 齐心冲目标价', 'Price-Push · Hit Target'),
    subtitle: L('70% 奖池 + 12% 团队全锁涨价解锁 · 100 A9 起锁仓永不爆仓', '70% Pool + 12% Team Price-Unlock · Lock from 100 A9'),
    badgeText: passed !== null ? `${passed}/${required} PASS` : pendingTxt,
    metrics: [
      { label: L('目标底价', 'Target'), value: targetPrice !== null ? `$${targetPrice.toFixed(4)}` : pendingTxt, tone: 'ink' },
      { label: L('距目标价', 'To Target'), value: gapStr, tone: gapPct !== null && gapPct <= 0 ? 'green' : 'gold' },
      { label: L('本轮奖池', 'Round Pool'), value: poolStr, tone: 'green' },
    ],
    progress: passed !== null
      ? {
          label: L(`12H 冲价血条（已确认 ${confirmed ?? passed}/${totalSlots}）`, `12H Push Bar (${confirmed ?? passed}/${totalSlots})`),
          rightText: `${passed} / ${required} ${L('达标', 'PASS')}`,
          pct: Math.round((passed / totalSlots) * 100),
          thresholdPct: Math.round((required / totalSlots) * 100),
        }
      : null,
    serialCode: team?.name ? String(team.name) : 'A9 SQUAD CALL',
    param: `invite_${teamPrefix}${ref}`,
    tall: false,
  });
}

export const VIRAL_POSTER_SCENES = Object.freeze(['chest', 'round', 'assist', 'squad']);
export const VIRAL_POSTER_SIZE = Object.freeze({ width: 1080, height: 1920 });

function safePosterValue(value, max = 120) {
  return String(value ?? '').replace(/\p{Extended_Pictographic}/gu, '').replace(/[\u0000-\u001f\u007f\u200d\ufe0e\ufe0f]/g, '').trim().slice(0, max);
}

export function buildViralPosterUrl(type, { ref, chestId, roundId, teamId } = {}) {
  if (!VIRAL_POSTER_SCENES.includes(type) || !/^[A-Z0-9]{6}$/i.test(String(ref || ''))) return '';
  if (type === 'assist' && !chestId) return '';
  if (type === 'round' && (roundId === null || roundId === undefined || roundId === '')) return '';
  if (type === 'squad' && !teamId) return '';
  const origin = webShareOrigin();
  if (!origin) return '';
  const url = new URL('/', origin);
  url.searchParams.set('ref', String(ref).toUpperCase());
  url.searchParams.set('from', type);
  if (type === 'assist' && chestId) url.searchParams.set('chest', safePosterValue(chestId, 80));
  if (type === 'round' && roundId !== null && roundId !== undefined) url.searchParams.set('round', safePosterValue(roundId, 24));
  if (type === 'squad' && teamId) url.searchParams.set('team', safePosterValue(teamId, 48));
  return url.href;
}

function posterA9Value({ raw, value } = {}) {
  if (/^\d+$/.test(String(raw ?? ''))) {
    const amount = BigInt(raw);
    const whole = amount / 1_000_000_000n;
    const fraction = (amount % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '');
    return `${whole.toLocaleString('en-US')}${fraction ? `.${fraction}` : ''} A9`;
  }
  if (Number.isFinite(Number(value)) && value !== null && value !== undefined && value !== '') {
    return `${Number(value).toLocaleString('en-US', { maximumFractionDigits: 9 })} A9`;
  }
  return L('待核验', 'Pending verification');
}

function posterRoundedRect(ctx, x, y, w, h, radius, fill, stroke = null, lineWidth = 1) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
}

function posterText(ctx, text, x, y, maxWidth, size, color, weight = 800, family = 'system-ui, sans-serif') {
  const value = safePosterValue(text, 200);
  let fontSize = size;
  ctx.textAlign = 'left';
  ctx.fillStyle = color;
  ctx.font = `${weight} ${fontSize}px ${family}`;
  while (fontSize > 26 && ctx.measureText(value).width > maxWidth) {
    fontSize -= 2;
    ctx.font = `${weight} ${fontSize}px ${family}`;
  }
  ctx.fillText(value, x, y, maxWidth);
}

function posterWrappedText(ctx, text, x, y, maxWidth, lineHeight, maxLines, size, color, weight = 700) {
  const chars = Array.from(safePosterValue(text, 240));
  const lines = [];
  let line = '';
  ctx.font = `${weight} ${size}px system-ui, sans-serif`;
  for (const char of chars) {
    const candidate = line + char;
    if (line && ctx.measureText(candidate).width > maxWidth) {
      lines.push(line.trim());
      line = char.trimStart();
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line.trim());
  lines.slice(0, maxLines).forEach((row, index) => {
    posterText(ctx, row, x, y + index * lineHeight, maxWidth, size, color, weight);
  });
  return Math.min(lines.length, maxLines);
}

function drawWebQrMatrix(ctx, x, y, size, url) {
  const code = qrcode(0, 'M');
  code.addData(url);
  code.make();
  const count = code.getModuleCount();
  const pad = 18;
  const step = (size - pad * 2) / count;
  posterRoundedRect(ctx, x, y, size, size, 18, '#FFFFFF', '#D8DCE5', 2);
  ctx.fillStyle = '#15161A';
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (code.isDark(row, col)) {
        ctx.fillRect(x + pad + col * step, y + pad + row * step, Math.ceil(step), Math.ceil(step));
      }
    }
  }
}

function drawViralPosterFooter(ctx, type, context, ref, url) {
  const y = 1436;
  ctx.save();
  ctx.strokeStyle = '#C9CED8';
  ctx.lineWidth = 3;
  ctx.setLineDash([12, 11]);
  ctx.beginPath();
  ctx.moveTo(88, y);
  ctx.lineTo(992, y);
  ctx.stroke();
  ctx.restore();
  posterRoundedRect(ctx, 64, 1454, 952, 396, 26, '#FFFFFF', '#D4D8E0', 2);
  ctx.fillStyle = '#F4F5F8';
  ctx.beginPath();
  ctx.arc(64, y, 20, -Math.PI / 2, Math.PI / 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(1016, y, 20, Math.PI / 2, Math.PI * 1.5);
  ctx.fill();

  posterText(ctx, ref, 108, 1555, 550, 76, '#15161A', 900, 'ui-monospace, SFMono-Regular, monospace');
  posterText(ctx, L('邀请短码', 'Invite code'), 112, 1602, 500, 28, '#6A707B', 700);
  const actions = {
    chest: L('微信扫码 → 右上角浏览器打开 · 领新人体验箱', 'Scan in WeChat, open in browser, and get a starter chest'),
    round: L('扫码围观本轮链上战报 · 加入下一轮头矿 6H', 'Scan to view this round report and join the next First 6H'),
    assist: L('扫码帮忙拆箱 · 也可领取自己的新人起始箱', 'Scan to help open the chest and get your own starter chest'),
    squad: L('扫码一键入队 · 邀请码：', 'Scan to join the squad · Invite code:') + ref,
  };
  posterWrappedText(ctx, actions[type], 110, 1680, 560, 44, 3, 30, '#15161A', 800);
  if (url) drawWebQrMatrix(ctx, 730, 1518, 248, url);
  ctx.fillStyle = '#69707B';
  ctx.font = '600 20px ui-monospace, SFMono-Regular, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(type.toUpperCase(), 854, 1798);
  ctx.textAlign = 'left';
}

export function renderViralPoster(canvas, type, context = {}) {
  if (!canvas || !VIRAL_POSTER_SCENES.includes(type)) return null;
  const ref = String(context.ref || getShareRef()).trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(ref)) return null;
  const url = buildViralPosterUrl(type, { ...context, ref });
  if (!url) return null;
  const width = VIRAL_POSTER_SIZE.width;
  const height = VIRAL_POSTER_SIZE.height;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.textBaseline = 'alphabetic';

  const isDemo = Boolean(config.isDemo);
  const ink = '#15161A';
  const red = '#E60012';
  const green = '#00A859';
  const white = '#FFFFFF';
  ctx.fillStyle = type === 'round' ? ink : type === 'assist' ? '#F4F5F8' : red;
  ctx.fillRect(0, 0, width, height);
  posterRoundedRect(ctx, 42, 42, 996, 1836, 48, type === 'round' ? ink : (type === 'assist' ? '#F4F5F8' : red), type === 'round' ? '#303239' : (type === 'assist' ? '#D9DDE5' : '#A9000D'), 10);

  if (type === 'chest') {
    posterRoundedRect(ctx, 82, 84, 916, 1290, 36, white, '#C9CED8', 3);
    posterRoundedRect(ctx, 82, 84, 916, 176, [36, 36, 0, 0], red);
    posterText(ctx, isDemo ? L('本地演示 · 非链上资产', 'LOCAL DEMO · NOT ON-CHAIN') : L('A9 宝箱直发 · 链上可验', 'A9 CHEST DIRECT · ON-CHAIN'), 124, 162, 820, 38, white, 900);
    posterText(ctx, L('本次实际到账', 'ACTUALLY RECEIVED'), 128, 410, 820, 36, '#626873', 800);
    posterText(ctx, posterA9Value({ raw: context.totalA9Raw, value: context.totalA9 }), 124, 548, 836, 96, red, 900, 'ui-monospace, SFMono-Regular, monospace');
    posterRoundedRect(ctx, 124, 662, 832, 332, 24, '#F4F5F8', '#E1E4EA', 2);
    posterText(ctx, L('获赠冲关卡', 'QUEST CARDS'), 160, 742, 740, 30, '#6A707B', 800);
    posterWrappedText(ctx, context.cardReward || L('奖励待核验', 'Reward pending verification'), 160, 826, 740, 62, 3, 48, ink, 900);
    posterText(ctx, safePosterValue(context.tierLabel || L('新人体验箱', 'Starter Chest'), 80), 160, 956, 740, 28, '#6A707B', 700);
    posterText(ctx, L('微信扫码 → 右上角浏览器打开 · 领你的新人体验箱', 'Scan in WeChat, open in browser, and get a starter chest'), 112, 1250, 848, 34, ink, 800);
  } else if (type === 'round') {
    posterRoundedRect(ctx, 82, 84, 916, 1290, 36, white, '#42444B', 3);
    posterRoundedRect(ctx, 116, 124, 848, 164, 26, green);
    const roundId = safePosterValue(context.roundId || '—', 24);
    posterText(ctx, L(`第 ${roundId} 轮 · 通关 PASS`, `ROUND ${roundId} · PASS`), 154, 226, 772, 58, white, 900);
    posterText(ctx, posterA9Value({ raw: context.rewardA9Raw, value: context.rewardA9 }), 124, 528, 836, 94, ink, 900, 'ui-monospace, SFMono-Regular, monospace');
    posterText(ctx, L('本轮实得 A9', 'ACTUAL REWARD THIS ROUND'), 128, 404, 830, 34, '#626873', 800);
    posterRoundedRect(ctx, 124, 676, 832, 206, 24, '#F4F5F8', '#DFE3E8', 2);
    const segments = context.qualifiedSegments !== null && context.qualifiedSegments !== undefined && Number.isSafeInteger(Number(context.qualifiedSegments))
      ? `${Number(context.qualifiedSegments)}/12`
      : L('待核验', 'Pending verification');
    posterText(ctx, L(`实际达标段数 ${segments}`, `QUALIFIED PERIODS ${segments}`), 160, 758, 750, 38, green, 900);
    posterWrappedText(ctx, L('100% 本金已退 · 20% 奖金秒提 + 14 天逐秒解锁', '100% principal returned · 20% reward instant + 14-day per-second unlock'), 128, 998, 816, 52, 3, 34, ink, 800);
    if (isDemo) posterText(ctx, L('本地演示 · 非链上结算', 'LOCAL DEMO · NOT ON-CHAIN'), 128, 1230, 820, 30, red, 800);
  } else if (type === 'assist') {
    posterRoundedRect(ctx, 82, 84, 916, 1290, 36, white, '#D9DDE5', 3);
    posterRoundedRect(ctx, 118, 122, 844, 112, 26, '#F5A623');
    const remaining = context.remainingFriends !== null && context.remainingFriends !== undefined && Number.isSafeInteger(Number(context.remainingFriends)) && Number(context.remainingFriends) >= 0
      ? Number(context.remainingFriends).toLocaleString('en-US')
      : L('待同步', 'Syncing');
    posterText(ctx, L(`免费宝箱 · 还差 ${remaining} 位好友`, `FREE CHEST · ${remaining} FRIENDS TO GO`), 154, 194, 772, 40, ink, 900);
    posterWrappedText(ctx, L('帮我点一下，一起领冲关卡', 'Help me open this chest and get Quest Cards'), 126, 424, 828, 84, 3, 68, ink, 900);
    posterWrappedText(ctx, L('无需买币，连上活跃 TON 钱包 10 秒帮拆，你也能领自己的新人起始箱', 'No purchase needed. Connect an active TON wallet for 10 seconds to help; you can get your own starter chest too.'), 132, 684, 810, 52, 5, 34, '#555C67', 700);
    posterRoundedRect(ctx, 132, 1024, 804, 54, 27, '#F6E7C8');
    posterRoundedRect(ctx, 132, 1024, Math.min(804, Math.max(0, 804 * (Number(context.progressPct) || 0) / 100)), 54, 27, '#F5A623');
    posterText(ctx, isDemo ? L('本地演示助力进度', 'LOCAL DEMO ASSIST PROGRESS') : L('好友助力进度', 'FRIEND ASSIST PROGRESS'), 132, 1160, 804, 34, '#8A5B0A', 800);
  } else {
    ctx.fillStyle = red;
    ctx.fillRect(42, 42, 496, 1836);
    ctx.fillStyle = white;
    ctx.fillRect(538, 42, 500, 1836);
    posterRoundedRect(ctx, 82, 84, 916, 1290, 36, white, '#C9CED8', 3);
    posterRoundedRect(ctx, 112, 122, 856, 112, 24, red);
    posterText(ctx, L('A9 冲关战队 · 招募同行', 'A9 QUEST SQUAD · RECRUITING'), 148, 194, 786, 40, white, 900);
    const name = safePosterValue(context.teamName || L('A9 冲关战队', 'A9 Quest Squad'), 48);
    posterWrappedText(ctx, L(`加入 ${name}，一起冲关分奖池`, `Join ${name} and share the Quest prize pool`), 126, 414, 828, 80, 3, 64, ink, 900);
    const memberCount = context.memberCount !== null && context.memberCount !== undefined && Number.isSafeInteger(Number(context.memberCount)) && Number(context.memberCount) >= 0
      ? Number(context.memberCount).toLocaleString('en-US')
      : '—';
    posterText(ctx, isDemo ? L(`演示人数 ${memberCount}`, `DEMO MEMBERS ${memberCount}`) : L(`当前人数 ${memberCount}`, `CURRENT MEMBERS ${memberCount}`), 132, 620, 804, 34, '#626873', 800);
    const benefits = [
      L('无 VPN 网页直连', 'Web access without VPN'),
      L('纯钱包零注册', 'Wallet only, no registration'),
      L('好友通关与购箱同享冲关卡返佣', 'Quest Card referrals for friend passes and chest orders'),
    ];
    benefits.forEach((benefit, index) => {
      const y = 760 + index * 154;
      posterRoundedRect(ctx, 132, y - 54, 804, 108, 20, index === 0 ? '#F4F5F8' : '#FFF2F3', '#E3E5EA', 2);
      posterText(ctx, benefit, 164, y + 12, 742, 32, index === 0 ? ink : red, 800);
    });
  }

  drawViralPosterFooter(ctx, type, context, ref, url);
  return { type, width, height, ref, url };
}

export async function downloadPosterPng(canvas, filename = 'A9-Poster.png') {
  if (!canvas) return;
  const dataUrl = canvas.toDataURL('image/png');
  if (typeof File === 'function' && typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof navigator.canShare === 'function') {
    const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), (char) => char.charCodeAt(0));
    const file = new File([bytes], filename, { type: 'image/png' });
    const shareData = { files: [file] };
    let canShare = false;
    try { canShare = navigator.canShare(shareData); } catch { /* use download fallback */ }
    if (canShare) {
      try {
        await navigator.share(shareData);
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }
  }
  const link = document.createElement('a');
  link.download = filename;
  link.href = dataUrl;
  link.click();
}

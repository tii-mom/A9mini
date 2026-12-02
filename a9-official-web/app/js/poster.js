// Shared A9 social card and local QR renderer.
import { store } from './store.js';
import { L } from './i18n.js';
import qrcode from './vendor/qrcode.js';
import { config } from './config.js';
import { buildRoundReportSharePayload, buildWebInviteLink, getShareRef, TEAM_ID_PATTERN, webShareOrigin } from './share.js';

function finiteNumOrNull(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function paintShareCard(canvas, {
  category, title, value, caption, details = [], progress, url, action,
  ref = '', demo = config.isDemo, story = false,
}) {
  if (!canvas) return false;
  const width = VIRAL_POSTER_SIZE.width;
  const height = story ? VIRAL_POSTER_SIZE.height : 1350;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  const ink = '#141720';
  const muted = '#485468';
  const red = '#E60012';
  const white = '#FFFFFF';
  const hero = story ? 306 : 190;
  const heroHeight = story ? 540 : 406;
  const footer = height - (story ? 505 : 292);

  ctx.fillStyle = '#F4F5F8';
  ctx.fillRect(0, 0, width, height);
  posterRoundedRect(ctx, 44, 53, 992, height - 92, 52, ink);
  posterRoundedRect(ctx, 44, 39, 992, height - 92, 52, white, ink, 6);

  posterRoundedRect(ctx, 84, hero - 102, 90, 62, 20, red);
  posterText(ctx, 'A9', 104, hero - 59, 63, 36, white, 900);
  posterText(ctx, category, 196, hero - 59, demo ? 550 : 790, 34, ink);
  if (demo) {
    posterRoundedRect(ctx, 767, hero - 102, 229, 62, 22, '#FFF0C9');
    posterText(ctx, L('演示数据', 'DEMO DATA'), 799, hero - 61, 166, 28, '#634000');
  }

  posterRoundedRect(ctx, 84, hero, 912, heroHeight, 36, red);
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  for (let row = 0; row < 6; row += 1) {
    for (let col = 0; col < 6; col += 1) {
      ctx.beginPath();
      ctx.arc(817 + col * 25, hero + 32 + row * 25, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  posterText(ctx, title, 132, hero + 104, 817, 65, white, 850);
  posterText(ctx, value, 132, hero + (story ? 328 : 254), 817, 132, white, 900);
  posterText(ctx, caption, 136, hero + (story ? 411 : 329), 805, 36, white, 750);

  let nextY = hero + heroHeight + (story ? 92 : 68);
  if (story && details.length === 1 && !progress) nextY += 95;
  if (progress && Number.isInteger(progress.total) && progress.total >= 1 && progress.total <= 24) {
    const cellWidth = (886 - (progress.total - 1) * 10) / progress.total;
    for (let i = 0; i < progress.total; i += 1) {
      posterRoundedRect(ctx, 97 + i * (cellWidth + 10), nextY - 25, cellWidth, 22, 7, i < progress.count ? red : '#E5E8EF');
    }
    nextY += story ? 95 : 65;
  }
  for (const [index, detail] of details.slice(0, 2).entries()) {
    const y = nextY + index * (story ? 126 : 102);
    posterText(ctx, detail.label, 98, y, 880, 28, muted, 750);
    posterText(ctx, detail.value, 98, y + (story ? 55 : 48), 880, 42, ink, 850);
  }

  posterRoundedRect(ctx, 84, footer, 912, story ? 254 : 220, 32, '#F4F5F8');
  const qrSize = story ? 204 : 182;
  const qrX = 968 - qrSize;
  const textWidth = (url ? qrX : 970) - 140;
  posterText(ctx, action, 115, footer + (story ? 84 : 70), textWidth, 44, ink, 850);
  if (ref) {
    posterText(ctx, L('邀请码', 'INVITE CODE'), 116, footer + (story ? 152 : 121), textWidth, 26, muted);
    posterText(ctx, ref, 114, footer + (story ? 214 : 177), textWidth, 54, ink, 900, 'ui-monospace, monospace');
  } else if (url) {
    posterText(ctx, L('扫码打开 A9', 'Scan to open A9'), 116, footer + (story ? 158 : 140), textWidth, 30, muted, 700);
  }
  if (url) drawWebQrMatrix(ctx, qrX, footer + (story ? 25 : 19), qrSize, url);
  return true;
}

export function renderRoundReportPoster(canvas, report, { story = false, inviteUrl = '' } = {}) {
  return paintShareCard(canvas, {
    category: L('公开战报', 'ROUND REPORT'),
    title: L(`第 ${report.roundId} 关`, `Stage ${report.roundId}`),
    value: report.qualified === null ? '—' : `${report.qualified} / ${report.total}`,
    caption: L(`达标时段 · ${report.threshold} 格通关`, `Qualified hours · ${report.threshold} to pass`),
    details: [
      { label: report.statusText, value: L(`目标价 ${report.targetStr}`, `Target price ${report.targetStr}`) },
      { label: L('数据截至', 'DATA AS OF'), value: report.dataAsOfText },
    ],
    progress: report.qualified === null ? null : { total: report.total, count: report.qualified },
    url: inviteUrl || report.webLink,
    action: inviteUrl ? L('查看战队邀请', 'View squad invite') : L('查看完整战报', 'View full report'),
    demo: report.isDemoCard,
    story,
  });
}

export function renderReferralPoster(canvas) {
  const { team } = store.state;
  const ref = getShareRef();
  const url = buildWebInviteLink(ref, team?.id);
  return paintShareCard(canvas, {
    category: L('战队邀请', 'SQUAD INVITE'),
    title: L('加入战队', 'Join the squad'),
    value: team?.name || 'A9',
    caption: L('一起挑战下一关', 'Take on the next stage together'),
    url,
    ref: url ? ref : '',
    action: url ? L('打开战队邀请', 'Open squad invite') : L('验证钱包后生成邀请', 'Verify wallet to create an invite'),
  });
}

export function renderProofFlexPoster(canvas, certInput) {
  const cert = certInput || store.state.certificates[0];
  const value = posterA9Value({ value: cert?.stakeTon });
  return paintShareCard(canvas, {
    category: L('参赛凭证', 'ENTRY CARD'),
    title: cert?.round ? L(`第 ${cert.round} 关`, `Stage ${cert.round}`) : L('参赛记录', 'Quest entry'),
    value: value ?? '—',
    caption: value === null ? L('暂无已核验凭证', 'No verified entry yet') : L('锁仓本金', 'A9 locked'),
    url: cert?.round ? buildRoundReportSharePayload({ currentRound: cert.round }).webLink : '',
    action: L('查看公开战报', 'View public report'),
  });
}

export function renderStoryPoster(canvas, { roundId } = {}) {
  const current = store.state.round || {};
  const id = roundId ?? current.currentRound;
  const round = id && String(id) === String(current.currentRound) ? current : { currentRound: id };
  const report = buildRoundReportSharePayload(round);
  if (report.available) return renderRoundReportPoster(canvas, report, { story: true });
  return paintShareCard(canvas, {
    category: L('公开战报', 'ROUND REPORT'),
    title: L('冲关战报', 'Quest report'),
    value: '—',
    caption: L('轮次待确认', 'Stage pending'),
    action: L('关注本轮进度', 'Follow the stage'),
    story: true,
  });
}

export function renderScenarioPoster(canvas, scenario = 'push', extra = {}) {
  const ref = getShareRef();
  if (scenario !== 'chest') {
    const current = store.state.round || {};
    const report = buildRoundReportSharePayload(current);
    if (!report.available) return renderReferralPoster(canvas);
    const inviteUrl = buildWebInviteLink(ref, store.state.team?.id);
    if (scenario !== 'win' || report.kind !== 'settled_passed') return renderRoundReportPoster(canvas, report, { inviteUrl });
    return paintShareCard(canvas, {
      category: L('通关战报', 'QUEST RESULT'),
      title: L(`第 ${report.roundId} 关通关`, `Stage ${report.roundId} passed`),
      value: report.qualified === null ? '—' : `${report.qualified} / ${report.total}`,
      caption: L('达标时段', 'Qualified hours'),
      details: [{ label: L('奖金领取', 'REWARD UNLOCK'), value: L('20% 秒提 · 80% 分 14 天解锁', '20% now · 80% over 14 days') }],
      url: inviteUrl || report.webLink,
      action: inviteUrl ? L('查看战队邀请', 'View squad invite') : L('查看完整战报', 'View full report'),
      demo: report.isDemoCard,
    });
  }
  const market = new URL('/#/market', webShareOrigin() || window.location.origin);
  const url = buildViralPosterUrl('chest', { ref }) || market.href;
  return paintShareCard(canvas, {
    category: L('宝箱商城', 'CHEST MALL'),
    title: L('固定 A9 到钱包', 'Fixed A9 to wallet'),
    value: posterA9Value({ raw: extra.totalA9Raw, value: extra.totalA9 }) ?? L('6 档宝箱', '6 chest tiers'),
    caption: L('冲关卡入金库', 'Quest Cards go to the Vault'),
    details: [{ label: L('箱价', 'CHEST PRICE'), value: L('0.99 GRAM 起 · 配送费另计', 'From 0.99 GRAM + delivery') }],
    url,
    action: L('查看宝箱', 'View chests'),
  });
}

export const VIRAL_POSTER_SCENES = Object.freeze(['chest', 'round', 'assist', 'squad']);
export const VIRAL_POSTER_SIZE = Object.freeze({ width: 1080, height: 1920 });

function safePosterValue(value, max = 120) {
  return String(value ?? '').replace(/\p{Extended_Pictographic}/gu, '').replace(/[\u0000-\u001f\u007f\u200d\ufe0e\ufe0f]/g, '').trim().slice(0, max);
}

export function buildViralPosterUrl(type, { ref, chestId, roundId, teamId } = {}) {
  if (!VIRAL_POSTER_SCENES.includes(type) || !/^[A-Z0-9]{6}$/i.test(String(ref || ''))) return '';
  if (type === 'assist' && !/^[a-z0-9_-]{1,80}$/i.test(chestId || '')) return '';
  if (type === 'round' && (!/^[1-9]\d{0,9}$/.test(String(roundId)) || Number(roundId) > 4294967295)) return '';
  if (type === 'squad' && !TEAM_ID_PATTERN.test(teamId || '')) return '';
  const origin = webShareOrigin();
  if (!origin) return '';
  const url = new URL('/', origin);
  url.searchParams.set('ref', String(ref).toUpperCase());
  url.searchParams.set('from', type);
  if (type === 'assist') url.searchParams.set('chest', chestId);
  if (type === 'round') url.searchParams.set('round', roundId);
  if (type === 'squad') url.searchParams.set('team', teamId);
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
  return null;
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

function drawWebQrMatrix(ctx, x, y, size, url) {
  const code = qrcode(0, 'M');
  code.addData(url);
  code.make();
  const count = code.getModuleCount();
  // Integer pixels and a four-module quiet zone survive social image resizing.
  const step = Math.floor(size / (count + 8));
  const pad = Math.floor((size - count * step) / 2);
  posterRoundedRect(ctx, x, y, size, size, 12, '#FFFFFF');
  ctx.fillStyle = '#141720';
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (code.isDark(row, col)) ctx.fillRect(x + pad + col * step, y + pad + row * step, step, step);
    }
  }
}

export function renderViralPoster(canvas, type, context = {}, { story = true } = {}) {
  if (!canvas || !VIRAL_POSTER_SCENES.includes(type)) return null;
  const ref = String(context.ref || getShareRef()).trim().toUpperCase();
  const url = buildViralPosterUrl(type, { ...context, ref });
  if (!url) return null;
  const amount = posterA9Value({ raw: context.totalA9Raw, value: context.totalA9 });
  const reward = posterA9Value({ raw: context.rewardA9Raw, value: context.rewardA9 });
  const members = finiteNumOrNull(context.memberCount);
  const remaining = finiteNumOrNull(context.remainingFriends);
  const progress = finiteNumOrNull(context.progressPct);
  const qualified = finiteNumOrNull(context.qualifiedSegments);
  const content = {
    chest: {
      category: L('开箱战报', 'UNBOXING'),
      title: context.tierLabel || L('A9 宝箱', 'A9 chest'),
      value: amount ?? (context.cardReward || '—'),
      caption: amount ? L('A9 到账', 'Delivered to wallet') : L('获赠冲关卡', 'Quest Cards received'),
      details: amount && context.cardReward ? [{ label: L('金库奖励', 'VAULT REWARD'), value: context.cardReward }] : [],
      action: L('看看 A9 宝箱', 'Explore A9 chests'),
    },
    round: {
      category: L('通关战报', 'QUEST RESULT'),
      title: L(`第 ${context.roundId} 关通关`, `Stage ${context.roundId} passed`),
      value: reward ?? '—',
      caption: L('本轮结算奖金', 'Reward at settlement'),
      progress: qualified === null ? null : { total: 12, count: qualified },
      details: [
        { label: L('达标时段', 'QUALIFIED HOURS'), value: qualified === null ? '—' : `${qualified} / 12` },
        { label: L('奖金领取', 'REWARD UNLOCK'), value: L('20% 秒提 · 80% 分 14 天解锁', '20% now · 80% over 14 days') },
      ],
      action: L('查看本轮战报', 'View this report'),
    },
    assist: {
      category: L('免费宝箱', 'FREE CHEST'),
      title: L('帮我拆宝箱', 'Help open my chest'),
      value: remaining === null ? '—' : remaining.toLocaleString('en-US'),
      caption: L('还需好友助力', 'More friends needed'),
      details: [
        { label: L('好友助力进度', 'ASSIST PROGRESS'), value: progress === null ? '—' : `${progress}%` },
        { label: L('助力方式', 'HOW TO HELP'), value: L('连接活跃 TON 钱包即可助力', 'Connect an active TON wallet') },
      ],
      action: L('帮好友拆箱', 'Help open the chest'),
    },
    squad: {
      category: L('战队邀请', 'SQUAD INVITE'),
      title: L('加入战队', 'Join the squad'),
      value: context.teamName || 'A9',
      caption: L('一起挑战下一关', 'Take on the next stage together'),
      details: [{ label: L('战队成员', 'SQUAD MEMBERS'), value: members === null ? '—' : members.toLocaleString('en-US') }],
      action: L('打开战队邀请', 'Open squad invite'),
    },
  }[type];
  if (!paintShareCard(canvas, { ...content, url, ref, story })) return null;
  return { type, width: canvas.width, height: canvas.height, ref, url };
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

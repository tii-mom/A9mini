/**
 * A9 Viral Growth Sharing Toolkit (Scheme 3 X Dynamic OG + Scheme 2 TG Story Helper)
 * - Zero Emoji, Zero guaranteed-return claims, full numbers only
 * - apiOrigin strictly falls back to window.location.origin when config.apiBase is empty
 */

import { config } from './config.js';
import { store } from './store.js';
import { serverNowMs, formatRoundA9, formatQuestCardReward } from './data.js';
import { deriveRoundUiState, deriveRoundReportStatus } from './round-state.js';
import { A9TMA, A9Haptic } from './tma.js';
import { escapeHtml, formatNum, showToast, copyText, openModal, closeModal } from './components.js';
import { icon } from './icons.js';
import { L } from './i18n.js';
import { fmtUsdOrDash } from './quest/quest-ui.js';

export const TEAM_ID_PATTERN = /^(?:G|T|TM|TEAM)-[A-Za-z0-9-]{1,32}$/i;
export const LEGACY_TEAM_ID_PATTERN = /^[A-Za-z0-9-]{1,48}$/;

export function normalizeTeamId(raw) {
  return String(raw || '').trim().replace(/^#+/, '').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 48);
}

export function isValidTeamId(raw) {
  return TEAM_ID_PATTERN.test(normalizeTeamId(raw));
}

export function isTestnetEnv() {
  const net = String(config.network || store.state.round?.protocolConfig?.network || '').trim().toLowerCase();
  return net === 'testnet';
}

export function resolveWebShareOrigin(network, href) {
  if (network !== 'testnet') return 'https://app.a9.lat';
  try {
    const current = new URL(href);
    if (current.protocol !== 'https:' || ['app.a9.lat', 'a9.lat', 'www.a9.lat', 'api.a9.lat'].includes(current.hostname)) return '';
    return current.origin;
  } catch { return ''; }
}

export function webShareOrigin() {
  if (config.isDemo && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)) return window.location.origin;
  if (typeof document !== 'undefined' && document.documentElement?.dataset?.entry === 'official' && config.network === 'mainnet') return 'https://a9.lat';
  return resolveWebShareOrigin(config.network, window.location.href);
}

export function getBotHandle() {
  const fromServer = store.state.round?.protocolConfig?.botHandle || store.state.round?.protocolConfig?.tgBotHandle;
  const fromGlobal = typeof window !== 'undefined' ? (window.__A9_CONFIG__?.botHandle || window.__A9_CONFIG__?.tgBotHandle) : '';
  const raw = String(fromServer || fromGlobal || '').trim().replace(/^@+/, '');
  const cleaned = /^[A-Za-z0-9_]{3,64}$/.test(raw) ? raw : '';
  if (isTestnetEnv()) {
    if (!cleaned || cleaned.toLowerCase() === 'a9_tonbot') return '';
    return cleaned;
  }
  return cleaned || 'A9_TonBot';
}

export function isBotHandleConfigured() {
  return Boolean(getBotHandle());
}

export function buildBotAddGroupUrl() {
  const bot = getBotHandle();
  if (!bot) return '';
  return `https://t.me/${bot}?startgroup=true`;
}

export function buildTeamInviteStartParam(teamId, userRef = getShareRef()) {
  const ref = String(userRef || '');
  if (ref && !/^[A-Za-z0-9_-]+$/.test(ref)) return '';
  const tid = normalizeTeamId(teamId);
  if (tid) {
    if (!TEAM_ID_PATTERN.test(tid)) return '';
    if (!ref) return `invite_${tid}`;
    const combined = `invite_${tid}_${ref}`;
    if (combined.length <= 64) return combined;
    const compact = `i_${tid}_${ref}`;
    return compact.length <= 64 ? compact : '';
  }
  if (!ref) return 'invite';
  return ref.length <= 57 ? `invite_${ref}` : '';
}

/** 生成标准 Telegram Mini App 深链：https://t.me/<bot>?startapp=<param> */
export function buildTmaDeepLink(startParam) {
  const safeParam = String(startParam || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  const bot = getBotHandle();
  if (!bot) return '';
  return safeParam ? `https://t.me/${bot}?startapp=${encodeURIComponent(safeParam)}` : `https://t.me/${bot}`;
}

export function getShareRef() {
  return store.state.user.referralCode || '';
}

export function buildWebInviteLink(ref = getShareRef(), teamId = null) {
  if (!/^[A-Z0-9]{6}$/i.test(ref)) return '';
  const origin = webShareOrigin();
  if (!origin) return '';
  const url = new URL('/', origin);
  url.searchParams.set('ref', ref.toUpperCase());
  if (TEAM_ID_PATTERN.test(teamId || '')) {
    url.searchParams.set('from', 'squad');
    url.searchParams.set('team', teamId);
  }
  return url.href;
}

/** Worker 动态 OG 短链：/c/:type/:id?ref=<uid> */
export function buildOgShareUrl(type, id, userRef = getShareRef()) {
  const apiOrigin = config.apiBase || window.location.origin;
  const base = `${apiOrigin}/c/${encodeURIComponent(type === 'bet' ? 'round' : type)}/${encodeURIComponent(String(id ?? '1'))}`;
  return userRef ? `${base}?ref=${encodeURIComponent(userRef)}` : base;
}

/** Telegram startapp 归因深链（统一走 TMA 深链，不带 mode 参数） */
export function buildStartAppLink(type, id, userRef = getShareRef()) {
  if (type === 'invite') {
    const param = buildTeamInviteStartParam(id, userRef);
    if (A9TMA.isTelegram()) return param ? buildTmaDeepLink(param) : '';
    const link = new URL(buildWebInviteLink(userRef) || 'https://app.a9.lat/');
    if (param) link.searchParams.set('startapp', param);
    return link.href;
  }
  const safeType = String(type === 'bet' ? 'round' : type || 'round').replace(/[^a-zA-Z0-9_-]/g, '');
  const safeId = String(id ?? '1').replace(/^A9-STAKE-/, '').replace(/[^a-zA-Z0-9_-]/g, '');
  const safeRef = String(userRef || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const candidate = safeRef ? `${safeType}_${safeId}_${safeRef}` : `${safeType}_${safeId}`;
  const param = candidate.length <= 64 ? candidate : `${safeType}_${safeId}`.slice(0, 64);
  if (A9TMA.isTelegram()) return buildTmaDeepLink(param);
  const link = new URL(buildWebInviteLink(userRef) || 'https://app.a9.lat/');
  link.searchParams.set('startapp', param);
  return link.href;
}

export function buildShareAngles(type, id, ctx = {}) {
  const r = store.state.round;
  const ui = deriveRoundUiState({ detail: r, user: store.state.user, serverNowMs: serverNowMs() });
  const demoPrefix = config.isDemo ? L('[演示模式] ', '[Demo] ') : '';
  const rawRound = ctx.roundId ?? r.currentRound;
  const roundNum = rawRound ? rawRound : L('待核验', 'TBD');
  const rawPassed = ctx.qualified ?? r.qualifiedCandles;
  const hasPassed = rawPassed !== null && rawPassed !== undefined && Number.isFinite(Number(rawPassed));
  const passed = hasPassed ? Number(rawPassed) : '—';
  const required = ctx.required ?? r.minQualifiedCandles ?? 8;
  const targetPrice = fmtUsdOrDash(r.targetPrice);
  const target = targetPrice === '—' ? L('待定', 'TBD') : targetPrice;
  const hasPool = r.rewardBudgetA9 !== null && r.rewardBudgetA9 !== undefined && Number.isFinite(Number(r.rewardBudgetA9)) && Number(r.rewardBudgetA9) > 0;
  const pool = hasPool ? `${Number(r.rewardBudgetA9).toLocaleString('en-US', { maximumFractionDigits: 9 })} A9` : null;
  const poolClause = pool ? L(`，本轮奖池 ${pool}`, `, pool ${pool}`) : '';
  const phaseZh = ui.stage === 'stake'
    ? (ui.inFirst6h ? '头矿 6 小时 5% 止损锁仓开放中' : '24 小时普通锁仓期开放中（10% 止损）')
    : ui.stage === 'charge'
      ? `12 小时冲价推进中（12 段中已确认 ${passed} 段，门槛 ${required} 段）`
      : ui.stage === 'settling'
        ? '12 小时冲价已结束，等待链上结算'
        : ui.stage === 'passed'
          ? `已结算通关（${passed}/12 段）`
          : ui.stage === 'failed'
            ? `已按止损退本结算（${passed}/12 段）`
            : ui.stage === 'aborted'
              ? '本轮已异常中止，开放 100% 无损退本'
              : '轮次状态同步中';
  const phaseEn = ui.stage === 'stake'
    ? (ui.inFirst6h ? 'First 6H 5% stop-loss lock open' : '24H standard lock open (10% stop-loss)')
    : ui.stage === 'charge'
      ? `12H push live (${passed}/12 confirmed, threshold ${required})`
      : ui.stage === 'settling'
        ? '12H push ended, awaiting settlement'
        : ui.stage === 'passed'
          ? `Settled Passed (${passed}/12)`
          : ui.stage === 'failed'
            ? `Settled Stop-Loss (${passed}/12)`
            : ui.stage === 'aborted'
              ? 'Aborted, 100% principal refund open'
              : 'Syncing';
  const tagDemo = (arr) => demoPrefix ? arr.map((a) => ({ ...a, text: `${demoPrefix}${a.text}` })) : arr;

  if (type === 'proof') {
    const stakeTon = formatNum(ctx.stakeTon || 0);
    return tagDemo([
      {
        key: 'data',
        label: L('数据派', 'Data'),
        text: L(
          `A9 第 ${roundNum} 轮涨价解锁凭证 #${id} 已生成：锁仓 ${stakeTon} A9（全员 1:1 分奖 · 封顶 5x），当前${phaseZh}，目标底价 ${target}。`,
          `A9 Round #${roundNum} Price-Unlock Pass #${id}: ${stakeTon} A9 locked (1:1 split · 5x cap). Status: ${phaseEn}, target ${target}.`
        )
      },
      {
        key: 'bull',
        label: L('看多派', 'Bullish'),
        text: L(
          `已参与 A9 第 ${roundNum} 轮涨价解锁池${poolClause}（封顶 5x · 永不爆仓，头矿 6H 仅 5% 止损），当前${phaseZh}！`,
          `Joined A9 Round #${roundNum} Price-Unlock${poolClause} (5x cap, no liquidation, First 6H 5% Stop-Loss). Status: ${phaseEn}!`
        )
      },
      {
        key: 'casual',
        label: L('吃瓜自嘲派', 'Banter'),
        text: L(
          `把 ${stakeTon} A9 锁进了 A9 第 ${roundNum} 轮涨价解锁池，当前${phaseZh}，赢了按份额分奖，没过也退 95%/90% 本金。`,
          `Locked ${stakeTon} A9 into A9 Round #${roundNum}. ${phaseEn}—share the pool if passed, 95%/90% refunded if missed.`
        )
      }
    ]);
  }

  if (type === 'burn') {
    const missGap = Number.isFinite(Number(passed)) ? Math.max(1, Number(required) - Number(passed)) : null;
    const gapText = missGap !== null
      ? L(`就差 ${missGap} 根小时线通关`, `missed by just ${missGap} hourly slot(s)`)
      : L('未满 8/12 达标线', 'missed the 8/12 line');
    const nextPoolZh = pool ? `下轮 ${pool} 奖池即将重开，` : '下轮即将重开，';
    const nextPoolEn = pool ? `Next ${pool} pool opens soon.` : 'Next round opens soon.';
    return tagDemo([
      {
        key: 'data',
        label: L('数据派', 'Data'),
        text: L(
          `A9 第 ${roundNum} 轮 ${gapText}（定格 ${passed}/${required} 段）——永不爆仓 · 自动止损：合约已开放头矿 6H 退 95% / 普通退 90% 本金，止损份额与半数奖池已链上通缩销毁。`,
          `A9 Round #${roundNum} ${gapText} (${passed}/${required} slots)—No Liquidation · Auto Stop-Loss: 95% (First 6H) / 90% refund open while stop-loss & half-pool burn on-chain.`
        )
      },
      {
        key: 'bull',
        label: L('看多派', 'Bullish'),
        text: L(
          `真通缩不嘴炮：A9 第 ${roundNum} 轮未通关触发自动止损，头矿 6H 退 95% / 普通退 90%，半数奖池链上永久通缩！${nextPoolZh}链上规则铁面无私。`,
          `Real on-chain deflation: A9 Round #${roundNum} triggered Auto Stop-Loss (95% First 6H / 90% refund) + half-pool permanent burn. ${nextPoolEn}`
        )
      },
      {
        key: 'casual',
        label: L('吃瓜自嘲派', 'Banter'),
        text: L(
          `现场目击 A9 第 ${roundNum} 轮结算：12H 冲价最终 ${passed}/${required} 段，${gapText}，永不爆仓自动止损退本（95%/90%）并通缩销毁半数奖池。下轮再战！`,
          `Witnessed A9 Round #${roundNum} settlement: 12H Push ended at ${passed}/${required} slots (${gapText})—No Liquidation · Auto Stop-Loss refund (95%/90%) & half-pool burn. Ready for next round!`
        )
      }
    ]);
  }

  if (type === 'chest') {
    const label = ctx.label || L('宝箱', 'Chest');
    const isBoost = ctx.source === 'SHOP_BOOST';
    const receipt = ctx.receipt;
    const order = ctx.order;
    const paidOrder = ctx.orderId && order?.orderId === ctx.orderId && order.status === 'COMPLETED';
    const openReceipt = receipt?.chest?.chestId === id && receipt?.chest?.status === 'OPENED';
    const issuedCards = openReceipt ? (receipt.issuedCards ?? receipt.cards) : null;
    const cardText = Array.isArray(issuedCards) && issuedCards.length > 0 ? formatQuestCardReward(issuedCards) : '';
    const walletPayout = paidOrder || (openReceipt && ['WALLET', 'DIRECT_WALLET'].includes(receipt.destination));
    const raw = paidOrder ? order.totalA9Raw : openReceipt ? receipt.rewardA9Raw : null;
    const hasAmount = typeof raw === 'string' && /^\d+$/.test(raw);
    let message = L(`来看看 A9 的【${label}】（冲关卡奖励）。`, `Explore [${label}] (Quest Card rewards) in A9.`);
    if (cardText) {
      message = L(`【${label}】已获得 ${cardText}（直入金库）。`, `[${label}] granted ${cardText} straight to my Vault.`);
    } else if (hasAmount && walletPayout) {
      message = L(`【${label}】已到账 ${formatRoundA9(raw)}（固定 A9 到钱包，冲关卡到金库）。`, `[${label}] paid ${formatRoundA9(raw)} (fixed A9 to wallet, Quest Cards to Vault).`);
    } else if (hasAmount && openReceipt && receipt.destination === 'PROMO_BALANCE') {
      message = L(`【${label}】历史奖励 ${formatRoundA9(raw)} 已入档。`, `[${label}] historical reward ${formatRoundA9(raw)} recorded.`);
    } else if (hasAmount && openReceipt && !paidOrder && receipt.destination === 'PENDING_VAULT') {
      message = L(`【${label}】奖励 ${formatRoundA9(raw)} 已记入金库，待解锁。`, `[${label}] added ${formatRoundA9(raw)} to my vault, pending unlock.`);
    }
    return tagDemo([
      {
        key: 'gift',
        label: L('分享宝箱', 'Share Chest'),
        text: message,
      },
      {
        key: 'banter',
        label: L('本轮动态', 'Stage Update'),
        text: L(`第 ${roundNum} 轮 · ${phaseZh}。${message}`, `Round ${roundNum} · ${phaseEn}. ${message}`),
      },
      {
        key: 'data',
        label: L('链上规则透明', 'Transparent'),
        text: isBoost
          ? L(
              `A9 宝箱商城透明规则：6 档固定 A9 额度 + 保底冲关卡（固定 A9 直发钱包，冲关卡直入金库），另付 0.06 GRAM 固定配送费，规则公开可查。`,
              `A9 Chest Mall rules: 6 fixed-A9 tiers + guaranteed Quest Cards (fixed A9 to wallet, Quest Cards to Vault), plus a 0.06 GRAM delivery fee, transparent on-chain.`
            )
          : L(
              `A9 协议双向开箱礼：仅需连接链上活跃 TON 钱包校验（0 扣款、防女巫公开可查），同行推进【${label}】（冲关卡奖励）并立得可秒开的青铜新手箱（打开得 2×T1 绑定冲关卡）。`,
              `A9 Protocol Co-Op Gift: active TON wallet check (0 transfer, transparent anti-sybil) advances [${label}] (Quest Card rewards) and unlocks an instant Starter Bronze Chest (opens to 2×T1 bound Quest Cards).`
            )
      }
    ]);
  }

  // Default: 'round' / 'invite'
  return tagDemo([
    {
      key: 'data',
      label: L('数据派', 'Data'),
      text: L(
        `A9 第 ${roundNum} 轮实时进度：${phaseZh}，目标底价 ${target}${poolClause}（全员 1:1 封顶 5x · 永不爆仓，未达标退 95%/90% 本金）。`,
        `A9 Round #${roundNum} status: ${phaseEn}, target ${target}${poolClause} (1:1 up to 5x · no liquidation, 95%/90% refund on miss).`
      )
    },
    {
      key: 'bull',
      label: L('看多派', 'Bullish'),
      text: L(
        `A9 第 ${roundNum} 轮（${phaseZh}）${poolClause}，头矿 6H 享 5% 轻止损，链上透明结算！`,
        `A9 Round #${roundNum} (${phaseEn})${poolClause}, First 6H 5% stop-loss, transparent on-chain settlement!`
      )
    },
    {
      key: 'casual',
      label: L('吃瓜自嘲派', 'Banter'),
      text: L(
        `A9 第 ${roundNum} 轮（${phaseZh}）${poolClause}：达标 ≥ 8/12 分奖，未达标自动止损退本。`,
        `A9 Round #${roundNum} (${phaseEn})${poolClause}: pass ≥ 8/12 to split the pool or auto stop-loss refund.`
      )
    }
  ]);
}

/**
 * 方案三：X 动态 OG 战报分享弹层（3 观点切角 + 自由编辑 + 复制 OG 短链）
 */
export function openXShareSheet({ type = 'round', id = '1', context = {} } = {}) {
  A9Haptic.light();
  const isRound = type === 'round' || type === 'bet' || type === 'burn' || type === 'proof';
  const roundId = Number(context.roundId ?? (type === 'proof' ? null : id));
  const cardType = type === 'proof' || type === 'bet' ? 'round' : type;
  const cardId = isRound && roundId > 0 ? roundId : id;
  const demoUrl = new URL(window.location.pathname, window.location.origin);
  demoUrl.searchParams.set('mode', 'demo');
  demoUrl.searchParams.set('startapp', `${cardType}_${cardId}`);
  const ogUrl = config.isDemo ? demoUrl.href : buildOgShareUrl(cardType, cardId);
  const imageOrigin = config.apiBase || window.location.origin;
  const imageUrl = `${imageOrigin}/c/img/${encodeURIComponent(cardType)}/${encodeURIComponent(String(cardId))}.png`;
  const previewTitle = isRound ? L(`A9 第 ${cardId} 关战报`, `A9 Stage ${cardId} report`) : L('A9 宝箱', 'A9 Chest');
  const angles = buildShareAngles(type, id, context);
  let activeKey = angles[0].key;

  openModal(`
    <div class="share-sheet">
    ${shareSheetHeader(L('分享到 X', 'Share to X'), 'x-share-close')}
    <div class="share-link-card">
      <strong id="x-card-fallback">${escapeHtml(config.isDemo ? L(`${previewTitle} · 演示`, `${previewTitle} · Demo`) : previewTitle)}</strong>
      ${!config.isDemo && imageOrigin.startsWith('https://') ? `<img id="x-card-img" alt="${escapeHtml(previewTitle)}" width="1200" height="630" hidden>` : ''}
    </div>

    <div class="seg-tabs" id="x-angle-tabs">
      ${angles.map(a => `<button class="seg-tab ${a.key === activeKey ? 'active' : ''}" data-x-angle="${a.key}" type="button">${a.label}</button>`).join('')}
    </div>

    <textarea id="x-share-textarea" class="share-textarea" rows="4" aria-label="${L('编辑分享文案', 'Edit share copy')}"></textarea>

    <div class="share-actions">
      <button class="btn btn-primary" id="x-share-post" type="button">${icon('xBrand', 15)} ${L('前往 X 发布', 'Post on X')}</button>
      <button class="btn btn-secondary" id="x-share-copy" type="button">${icon('copy', 15)} ${L('复制链接', 'Copy link')}</button>
    </div>
    </div>
  `);

  const previewImage = document.getElementById('x-card-img');
  if (previewImage) {
    previewImage.onload = () => {
      previewImage.hidden = false;
      const fallback = document.getElementById('x-card-fallback');
      if (fallback) fallback.hidden = true;
    };
    previewImage.src = imageUrl;
  }
  const textarea = document.getElementById('x-share-textarea');
  if (textarea) textarea.value = angles[0].text;

  const closeBtn = document.getElementById('x-share-close');
  if (closeBtn) closeBtn.onclick = closeModal;

  document.querySelectorAll('[data-x-angle]').forEach(btn => {
    btn.onclick = () => {
      A9Haptic.tick();
      activeKey = btn.dataset.xAngle;
      const found = angles.find(a => a.key === activeKey);
      document.querySelectorAll('[data-x-angle]').forEach(b => b.classList.toggle('active', b.dataset.xAngle === activeKey));
      if (textarea && found) textarea.value = found.text;
    };
  });

  const postBtn = document.getElementById('x-share-post');
  if (postBtn) {
    postBtn.onclick = () => {
      A9Haptic.success();
      const text = (textarea?.value || angles[0].text).trim();
      const intentUrl = `https://x.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(ogUrl)}`;
      A9TMA.openExternalLink(intentUrl);
      closeModal();
    };
  }

  const copyBtn = document.getElementById('x-share-copy');
  if (copyBtn) {
    copyBtn.onclick = () => {
      copyText(ogUrl, L('链接已复制', 'Link copied'));
    };
  }
}

/**
 * 方案二：统一触发 TG Story 发布或安全降级闭环
 * - 当未显式传入 mediaUrl 且 apiOrigin 为公网 https:// 时，自动拼装 /c/img/:type/:id.png?ratio=9x16 真 PNG 竖图；
 * - 本地 http:// 或非 TG 环境自动走 9:16 Canvas PNG 下载 + 复制 startapp 深链降级闭环。
 */
export function triggerStoryShare({ canvas, type = 'round', id = '1', text = '', mediaUrl = null, filename = 'A9-Story-9x16.png' } = {}) {
  A9Haptic.light();
  const widgetLink = buildStartAppLink(type, id);
  if (!widgetLink) {
    showToast(L('当前环境未配置官方 Bot 句柄，暂无法生成 Telegram Story 深链', 'Bot handle is not configured for this environment; Story link unavailable'), 'amber');
    return;
  }
  const apiOrigin = config.apiBase || window.location.origin;
  const resolvedMediaUrl = !config.isDemo && (mediaUrl || (apiOrigin.startsWith('https://')
    ? `${apiOrigin}/c/img/${encodeURIComponent(type)}/${encodeURIComponent(String(id ?? '1'))}.png?ratio=9x16`
    : null));
  const res = A9TMA.shareToStory({
    mediaUrl: resolvedMediaUrl,
    text,
    widgetLink,
    fallbackCanvas: canvas,
    filename
  });
  if (res.mode === 'native') {
    showToast(L('已调起 Telegram Story 编辑器', 'Opened Telegram Story editor'));
  } else {
    copyText(widgetLink, L('已保存 9:16 战报并复制专属链接，可在 Telegram Story 中直接添加链接贴纸发布', 'Saved 9:16 poster & copied link for Telegram Story sticker'));
  }
}

function shareSheetHeader(title, closeId) {
  return `
    <div class="sheet-handle"></div>
    <div class="share-sheet-head">
      <h2 class="card-title">${escapeHtml(title)}</h2>
      <button class="icon-btn" id="${closeId}" type="button" aria-label="${L('关闭', 'Close')}">${icon('x', 16)}</button>
    </div>`;
}

function attachShareImage({ scope, title, filename, render, download }) {
  const canvas = scope.querySelector('canvas');
  const image = scope.querySelector('img');
  const status = scope.querySelector('[role="status"]');
  const save = scope.querySelector('[data-share-save]');
  const formats = [...scope.querySelectorAll('[data-share-format]')];
  function update(story) {
    for (const button of formats) button.setAttribute('aria-pressed', String(button.dataset.shareFormat === (story ? 'story' : 'feed')));
    try {
      if (!render(canvas, story)) throw new Error('Poster unavailable');
      image.src = canvas.toDataURL('image/png');
      image.alt = title;
      image.hidden = false;
      status.hidden = true;
      save.disabled = false;
    } catch {
      image.hidden = true;
      status.textContent = L('图片暂时无法生成，可以复制链接。', 'Image unavailable. You can still copy the link.');
      status.hidden = false;
      save.disabled = true;
    }
  }
  for (const button of formats) button.onclick = () => update(button.dataset.shareFormat === 'story');
  save.onclick = () => {
    void download(canvas, `${filename}-${canvas.height === 1920 ? 'story' : 'feed'}.png`).catch(() => {
      showToast(L('保存失败，可以长按图片保存。', 'Save failed. Touch and hold the image to save it.'), 'amber');
    });
  };
  update(false);
}

function shareImageControls(copyId, saveId, extra = '') {
  return `
    <div class="share-format" role="group" aria-label="${L('图片比例', 'Image size')}">
      <button type="button" data-share-format="feed" aria-pressed="true">${L('动态', 'Feed')} <small>4:5</small></button>
      <button type="button" data-share-format="story" aria-pressed="false">${L('快拍', 'Story')} <small>9:16</small></button>
    </div>
    <div class="share-actions">
      <button class="q-btn q-btn-red" id="${saveId}" data-share-save type="button" disabled>${icon('download', 16)} ${L('分享图片', 'Share image')}</button>
      <button class="q-btn q-btn-ghost" id="${copyId}" type="button">${icon('copy', 16)} ${L('复制链接', 'Copy link')}</button>
      ${extra}
    </div>`;
}

const shareImagePreview = (imageId = '') => `
  <div class="share-image-preview">
    <canvas hidden></canvas>
    <img class="share-image" ${imageId ? `id="${imageId}"` : ''} alt="" hidden>
    <p role="status">${L('正在生成图片…', 'Creating image…')}</p>
  </div>`;

export async function openViralPosterSheet({ type = 'chest', context = {} } = {}) {
  const { buildViralPosterUrl, downloadPosterPng, renderViralPoster } = await import('./poster.js');
  const ref = String(context.ref || getShareRef()).toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(ref)) {
    showToast(L('验证钱包后才能生成邀请码', 'Verify your wallet to create an invite code'), 'amber');
    return { available: false, reason: 'MISSING_REF' };
  }
  const url = buildViralPosterUrl(type, { ...context, ref });
  if (!url) {
    showToast(L('分享链接暂不可用', 'Share link is unavailable'), 'amber');
    return { available: false, reason: 'INVALID_SCENE' };
  }

  const title = {
    chest: L('分享开箱战报', 'Share your unboxing'),
    round: L('分享通关战报', 'Share your result'),
    assist: L('邀请好友助力', 'Ask friends to help'),
    squad: L('分享战队邀请', 'Share squad invite'),
  }[type];
  openModal(`
    <div class="share-sheet" id="q-viral-poster-sheet">
      ${shareSheetHeader(title, 'q-viral-poster-close')}
      ${shareImagePreview('q-viral-poster-image')}
      <p class="share-sheet-note">${L('手机可长按图片保存。', 'Touch and hold the image to save it.')}</p>
      ${shareImageControls('q-viral-poster-copy', 'q-viral-poster-download')}
    </div>
  `);
  const scope = document.getElementById('q-viral-poster-sheet');
  document.getElementById('q-viral-poster-close').onclick = closeModal;
  document.getElementById('q-viral-poster-copy').onclick = () => copyText(url, L('链接已复制', 'Link copied'));
  let output;
  attachShareImage({
    scope, title, filename: `A9-${type}`, download: downloadPosterPng,
    render: (canvas, story) => {
      output = renderViralPoster(canvas, type, { ...context, ref }, { story });
      return output;
    },
  });
  return output ? { available: true, output } : { available: false, reason: 'RENDER_FAILED' };
}

/** 将时间戳格式化为公开分享卡可读的截止时刻（缺失返回 null，UI 显示“待确认”）。 */
export function formatShareSnapshotTime(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = n < 1e12 ? n * 1000 : n;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 构造固定轮次战报的纯公开分享载荷：
 * - 固定绑定传入 roundView 的轮号、时段、结果与数据截至时刻（绝不拿当前轮替身）；
 * - 演示模式明确标注“演示” / “Demo”；
 * - 绝不夹带个人余额、票据、订单、钱包地址或私密身份数据。
 */
export function buildRoundReportSharePayload(roundView, { origin = null, pathname = null, mode = null } = {}) {
  const rid = Number(roundView?.currentRound ?? roundView?.returnedRoundId ?? roundView?.requestedRoundId);
  if (!roundView || !Number.isInteger(rid) || rid < 1 || roundView.roundAvailability === 'unavailable') {
    return {
      available: false,
      reason: 'REPORT_UNAVAILABLE',
      roundId: Number.isInteger(rid) && rid > 0 ? rid : null,
      isDemoCard: Boolean(config.isDemo || roundView?.source === 'fixture'),
      message: L('该轮战报数据暂不可用，暂不支持生成分享链接。', 'Round report data is unavailable; sharing is disabled.'),
    };
  }
  const isDemoCard = Boolean(config.isDemo || roundView.source === 'fixture');
  // A2: 分享、首页、历史战报共用 round-state.js 的统一派生，杜绝 7/12 结算被写成已达 8/12 门槛。
  const report = deriveRoundReportStatus(roundView, serverNowMs());
  const statusText = report.statusText;
  const scoreText = report.scoreText;
  const targetStr = fmtUsdOrDash(roundView.targetPrice);
  const dataAsOfMs = roundView.settledAt ?? roundView.lastConfirmedCandleAt ?? roundView.lastValidPriceAt ?? roundView.syncedAt ?? null;
  const dataAsOfText = formatShareSnapshotTime(dataAsOfMs) || L('待确认', 'Pending');

  const startParam = `round_${rid}`;
  const tmaLink = buildTmaDeepLink(startParam);
  const resolvedOrigin = origin || (typeof window !== 'undefined' ? window.location.origin : '');
  const resolvedPath = pathname || (typeof window !== 'undefined' ? window.location.pathname : '/');
  const qs = new URLSearchParams();
  qs.set('mode', mode || (isDemoCard ? 'demo' : 'live'));
  qs.set('startapp', startParam);
  const webLink = resolvedOrigin ? `${resolvedOrigin}${resolvedPath}?${qs.toString()}` : `?${qs.toString()}`;
  const shareUrl = (A9TMA.isTelegram() && tmaLink) ? tmaLink : webLink;
  const demoBadge = isDemoCard ? L('【演示战报】', '[DEMO REPORT] ') : '';

  const text = L(
    `${demoBadge}A9 第 ${rid} 关战报 · ${statusText} | ${scoreText} | 目标价 ${targetStr} | 数据截至 ${dataAsOfText}。免钱包直接核对 12 格判定依据：`,
    `${demoBadge}A9 Stage ${rid} Report · ${statusText} | ${scoreText} | Target ${targetStr} | Data as of ${dataAsOfText}. Inspect all 12 slots without a wallet:`
  );

  return {
    available: true,
    roundId: rid,
    startParam,
    kind: report.kind,
    shareUrl,
    tmaLink,
    webLink,
    isDemoCard,
    statusText,
    scoreText,
    qualified: report.qualified,
    threshold: report.threshold,
    total: report.total,
    targetStr,
    dataAsOfText,
    text,
  };
}

function reportSocialLink(payload) {
  if (!payload.isDemoCard && config.apiBase?.startsWith('https://')) {
    return buildOgShareUrl('round', payload.roundId, '');
  }
  return payload.shareUrl;
}

/** Fixed-round public report. The export uses only the same public snapshot as the link. */
export function openRoundReportShareSheet(roundView, opts = {}) {
  A9Haptic.light();
  const payload = buildRoundReportSharePayload(roundView, opts);
  const title = payload.available
    ? L(`分享第 ${payload.roundId} 关战报`, `Share Stage ${payload.roundId} report`)
    : L('分享战报', 'Share report');
  const onClose = () => {
    closeModal();
    opts.onCancel?.();
  };
  if (!payload.available) {
    openModal(`
      <div class="share-sheet">
        ${shareSheetHeader(title, 'q-report-share-close')}
        <p class="share-sheet-empty" id="q-report-share-unavailable">${escapeHtml(payload.message)}</p>
        <button class="btn btn-secondary" id="q-report-share-cancel" type="button">${L('关闭', 'Close')}</button>
      </div>`);
  } else {
    const telegram = Boolean(A9TMA.isTelegram() && typeof window.Telegram?.WebApp?.openTelegramLink === 'function');
    const nativeShare = telegram || typeof globalThis.navigator?.share === 'function';
    const nativeAction = nativeShare
      ? `<button class="q-btn q-btn-ghost share-native" id="q-report-share-native" type="button">${icon('send', 16)} ${telegram ? L('转发到 Telegram', 'Share in Telegram') : L('转发战报', 'Share report')}</button>`
      : '';
    openModal(`
      <div class="share-sheet" id="q-report-share-sheet">
        ${shareSheetHeader(title, 'q-report-share-close')}
        <div id="q-report-share-preview" data-share-round="${payload.roundId}" data-share-demo="${payload.isDemoCard ? '1' : '0'}">
          ${shareImagePreview()}
        </div>
        <p class="share-sheet-note">
          ${payload.isDemoCard ? `<strong id="q-report-share-demo-badge">${L('演示数据', 'Demo data')}</strong>` : ''}
          ${L('任何人都可打开这份公开战报。', 'Anyone with the link can open this public report.')}
        </p>
        ${shareImageControls('q-report-share-copy', 'q-report-share-save', nativeAction)}
        <button class="share-cancel" id="q-report-share-cancel" type="button">${L('取消', 'Cancel')}</button>
      </div>`);
    const shareUrl = reportSocialLink(payload);
    const copy = () => copyText(shareUrl, L('战报链接已复制', 'Report link copied'));
    const copyBtn = document.getElementById('q-report-share-copy');
    if (copyBtn) copyBtn.onclick = copy;
    const nativeBtn = document.getElementById('q-report-share-native');
    if (nativeBtn) nativeBtn.onclick = async () => {
      if (telegram) {
        A9TMA.shareInvite(shareUrl, payload.text);
        closeModal();
        return;
      }
      try {
        await navigator.share({ title, text: payload.text, url: shareUrl });
      } catch (error) {
        if (error?.name !== 'AbortError') await copy();
      }
    };
    const scope = document.getElementById('q-report-share-sheet');
    if (scope?.querySelector) void import('./poster.js').then(({ renderRoundReportPoster, downloadPosterPng }) => {
      if (!scope.isConnected) return;
      attachShareImage({
        scope, title: `${title} · ${payload.statusText} · ${payload.scoreText} · ${L('目标价', 'Target')} ${payload.targetStr} · ${L('数据截至', 'Data as of')} ${payload.dataAsOfText}`,
        filename: `A9-stage-${payload.roundId}`, download: downloadPosterPng,
        render: (canvas, story) => renderRoundReportPoster(canvas, payload, { story }),
      });
    }).catch(() => {
      const status = scope.querySelector('[role="status"]');
      if (status) status.textContent = L('图片暂时无法生成，可以复制链接。', 'Image unavailable. You can still copy the link.');
    });
  }
  for (const id of ['q-report-share-close', 'q-report-share-cancel']) {
    const button = document.getElementById(id);
    if (button) button.onclick = onClose;
  }
  return { available: payload.available, payload };
}

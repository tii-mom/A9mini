/**
 * Tab 4 · 战队（#/team）— A9 Quest 视图层
 *
 * - 复用 share.js（基于 protocolConfig.botHandle）生成邀请链接与 Telegram 原生分享；
 * - 保留队长绑定/核验 TG 群流程（bindTeamGroupTg / verifyTeamGroupTg）与队长建队奖励状态；
 * - 对接 fetchMyChests（5 阶免费任务宝箱，受 chestMall.openEnabled 门控）、fetchPromoBalance、
 *   fetchMyStakeReferrals（通关返佣明细）、fetchRoundAirdropDraws（空投公示）；
 * - 推广额度图使用静态协议配额，任务进度使用服务端已知数据。
 */

import { store } from '../store.js';
import { config } from '../config.js';
import { A9Haptic, A9TMA } from '../tma.js';
import { escapeHtml, copyText, showToast, closeModal } from '../components.js';
import { L } from '../i18n.js';
import { canonicalWalletKey, tonConnect } from '../tonconnect.js';
import {
  buildWebInviteLink,
  buildBotAddGroupUrl,
  getBotHandle,
  isBotHandleConfigured,
  getShareRef,
  openViralPosterSheet,
  normalizeTeamId,
  isValidTeamId,
  LEGACY_TEAM_ID_PATTERN,
} from '../share.js';
import {
  PROTOCOL_SPECS,
  rawToA9,
  formatRoundA9,
  formatPromoReward,
  formatQuestCardReward,
  formatEstimatedA9,
  getEffectiveUserId,
  getWalletSession,
  fetchMe,
  fetchMyChests,
  fetchPromoBalance,
  fetchWalletTeam,
  fetchMyStakeReferrals,
  fetchRoundAirdropDraws,
  openChestById,
  joinTeam,
  bindTeamGroupTg,
  verifyTeamGroupTg,
} from '../data.js';
import {
  qIcon,
  chestArtSvg,
  finiteOrNull,
  fmtExactA9,
  fmtIntOrDash,
  fmtRawGramOrDash,
  openQuestSheet,
} from './quest-ui.js';
import { showFreeChestReward } from './chest-view.js';

let teamViewSeq = 0;

function formatTeamActionError(err, fallback) {
  const msg = String(err?.message || err || '');
  if (err?.code === 'NOT_CAPTAIN' || /NOT_CAPTAIN|403/i.test(msg)) {
    return L('仅队长本人可操作，或该战队编号已被其他队长占用', 'Captain only, or this Squad ID is already owned by another captain');
  }
  if (err?.code === 'TEAM_SWITCH_COOLDOWN' || /TEAM_SWITCH_COOLDOWN/i.test(msg)) {
    return L('换队冷却期内（7 天内不可切换战队）', 'Squad switch cooldown active (7 days)');
  }
  if (err?.code === 'GROUP_ALREADY_BOUND' || /GROUP_ALREADY_BOUND/i.test(msg)) {
    return L('该电报群已绑定其他战队', 'This Telegram group is already bound to another squad');
  }
  if (err?.code === 'TEAM_NOT_FOUND' || /not found/i.test(msg)) {
    return L('未找到该战队编号，请核对后重试', 'Squad ID not found. Check and try again.');
  }
  return msg || fallback;
}

function renderRequirement(label, thresholdLabel, current, target, currentText, targetText, unit = '') {
  if (target === null || target <= 0) return '';
  const suffix = unit ? ` ${unit}` : '';
  if (current === null) {
    return `<div class="q-req-tag"><span>${thresholdLabel}</span><b class="q-num">≥ ${targetText}${suffix}</b></div>`;
  }
  const progress = Math.max(0, Math.min(current, target));
  const comparison = `${currentText} / ${targetText}${suffix}`;
  return `<div class="q-req">
    <span>${label}</span>
    <em class="q-num">${comparison}</em>
    <span class="q-mini" role="progressbar" aria-label="${label}" aria-valuenow="${progress}" aria-valuemax="${target}" aria-valuetext="${comparison}"><i class="${current >= target ? 'ok' : ''}" style="width:${progress / target * 100}%"></i></span>
  </div>`;
}

function formatVolume(raw, amount) {
  const exact = fmtRawGramOrDash(raw);
  return exact === '—'
    ? amount?.toLocaleString('en-US', { maximumFractionDigits: 9 }) ?? '—'
    : exact.replace(/ GRAM$/, '');
}

/** 渲染 Tab 4 · 战队主视图 */
export function renderTeamInviteView(root, navigate, param = null, query = {}) {
  return renderTeamView(root, navigate, param, { ...query, inviteOnly: true });
}

export function renderTeamView(root, _navigate, _param = null, query = {}) {
  const seq = ++teamViewSeq;
  const isLive = !config.isDemo;
  const rawInvite = typeof query?.invite === 'string' ? normalizeTeamId(query.invite) : '';
  const initialInviteId = rawInvite && (isValidTeamId(rawInvite) || LEGACY_TEAM_ID_PATTERN.test(rawInvite)) ? rawInvite : '';

  let loadSeq = 0;
  const state = {
    chestsData: null,
    chestsLoading: true,
    chestsError: false,
    promo: null,
    stakeRefs: null,
    airdrops: [],
    airdropError: false,
    loading: isLive,
    teamLoading: isLive,
    openingFreeId: null,
    team: null,
    teamError: false,
    inviteTeamId: initialInviteId,
    inviteDismissed: false,
    joiningInvite: false,
    inviteError: '',
    inlineJoining: false,
    inlineTeamId: '',
    inlineJoinError: '',
    selectedTierIdx: null,
    lastWallet: store.state.user.connected ? store.state.user.address : null,
    lastSession: getWalletSession(),
  };

  const verifiedWallet = () => {
    const { address, walletChain, walletVerified } = store.state.user;
    const session = getWalletSession();
    return Boolean(walletVerified && session?.walletKey === canonicalWalletKey(address)
      && String(session.network) === String(walletChain));
  };
  const inviteState = (link) => {
    if (!store.state.user.connected || !store.state.user.address) return 'connect';
    if (isLive && !verifiedWallet()) return 'verify';
    if (state.loading) return 'loading';
    if (state.teamError || !/^[A-Z0-9]{6}$/i.test(getShareRef())) return 'retry';
    return link ? 'ready' : 'code-only';
  };

  const openBindTgSheet = () => {
    const botHandle = getBotHandle();
    const safeBotHandle = escapeHtml(botHandle);
    const botConfigured = isBotHandleConfigured();
    const addGroupUrl = buildBotAddGroupUrl();
    openQuestSheet(
      L('队长绑定 / 核验电报群', 'Captain TG Group Bind & Verify'),
      `
        <div class="q-notice ${botConfigured ? 'blue' : 'amber'}" style="margin-bottom:10px;">
          ${qIcon('shield', 16)}
          <span>${botConfigured
            ? L(`将 @${safeBotHandle} 设为群管理员，再提交群名并发起核验。`, `Add @${safeBotHandle} as a group admin, then submit the handle and verify.`)
            : L('当前环境未配置 Bot，暂无法核验。', 'Group verification requires a configured Bot.')}</span>
        </div>
        ${botConfigured ? `
          <div class="q-sec-t" style="margin:0 0 6px;">${L('第 1 步 · 拉 Bot 进群并设为管理员', 'Step 1 · Add Bot as Group Admin')}</div>
          <div class="q-btn-row" style="margin-bottom:12px;">
            <button class="q-btn q-btn-ghost q-btn-sm q-grow" id="q-tg-copy-bot" type="button">${L(`复制 @${safeBotHandle}`, `Copy @${safeBotHandle}`)}</button>
            <button class="q-btn q-btn-blue q-btn-sm q-grow" id="q-tg-add-bot" type="button">${L('一键拉 Bot 进群', 'Add Bot to Group')}</button>
          </div>
        ` : ''}
        <div class="q-sec-t" style="margin:0 0 6px;">${L('第 2 步 · 填写群名并完成核验', 'Step 2 · Submit Handle & Verify')}</div>
        <div class="q-amt-box" style="margin-bottom:10px;">
          <input id="q-tg-handle-input" type="text" aria-label="${L('电报群用户名', 'Telegram group handle')}" placeholder="@YourSquadGroup" style="font-size:16px;font-weight:700;" ${botConfigured ? '' : 'disabled'} />
        </div>
        <div class="q-btn-row">
          <button class="q-btn q-btn-ghost q-grow q-btn-sm" id="q-tg-submit-bind" type="button" ${botConfigured ? '' : 'disabled'}>${L('提交群名', 'Submit Handle')}</button>
          <button class="q-btn q-btn-blue q-grow q-btn-sm" id="q-tg-verify-now" type="button" ${botConfigured ? '' : 'disabled'}>${L('发起群核验', 'Verify Group')}</button>
        </div>
      `
    );

    const copyBotBtn = document.getElementById('q-tg-copy-bot');
    if (copyBotBtn && botHandle) {
      copyBotBtn.onclick = () => copyText(`@${botHandle}`, L(`已复制 @${botHandle}`, `Copied @${botHandle}`));
    }
    const addBotBtn = document.getElementById('q-tg-add-bot');
    if (addBotBtn && addGroupUrl) {
      addBotBtn.onclick = () => A9TMA.openExternalLink(addGroupUrl);
    }

    const teamId = isLive ? state.team?.teamId : store.state.team?.id;
    const bindBtn = document.getElementById('q-tg-submit-bind');
    const verifyBtn = document.getElementById('q-tg-verify-now');
    const inp = document.getElementById('q-tg-handle-input');
    let sheetBusy = false;

    const setSheetBusy = (busy, mode = '') => {
      sheetBusy = busy;
      if (bindBtn) {
        bindBtn.disabled = busy || !botConfigured;
        bindBtn.textContent = busy && mode === 'bind' ? L('提交中…', 'Submitting…') : L('提交群名', 'Submit Handle');
      }
      if (verifyBtn) {
        verifyBtn.disabled = busy || !botConfigured;
        verifyBtn.textContent = busy && mode === 'verify' ? L('核验中…', 'Verifying…') : L('发起群核验', 'Verify Group');
      }
    };

    if (bindBtn) {
      bindBtn.onclick = async () => {
        if (sheetBusy || !botConfigured) return;
        const handle = String(inp?.value || '').trim();
        if (!handle) {
          showToast(L('请输入有效的电报群用户名', 'Enter a valid Telegram group handle'), 'amber');
          return;
        }
        setSheetBusy(true, 'bind');
        try {
          await bindTeamGroupTg({ teamId, tgGroupHandle: handle });
          showToast(L('已提交待核验，请完成 Bot 入群授权后点击核验', 'Submitted for verification'));
        } catch (e) {
          showToast(formatTeamActionError(e, L('提交群绑定失败', 'Bind request failed')), 'error');
        } finally {
          setSheetBusy(false);
        }
      };
    }

    if (verifyBtn) {
      verifyBtn.onclick = async () => {
        if (sheetBusy || !botConfigured) return;
        setSheetBusy(true, 'verify');
        try {
          await verifyTeamGroupTg({ teamId });
          A9Haptic.success();
          showToast(L('Telegram 群核验已通过！', 'Telegram group verified!'));
          closeModal();
          void loadAll();
        } catch (e) {
          showToast(formatTeamActionError(e, L('群核验未通过，请确认 Bot 已入群且为管理员', 'Verification failed; ensure Bot is group admin')), 'error');
        } finally {
          setSheetBusy(false);
        }
      };
    }
  };

  const paint = ({ preserveFocus = false } = {}) => {
    if (seq !== teamViewSeq || !root.isConnected) return;
    const focused = preserveFocus && root.contains?.(document.activeElement) ? document.activeElement : null;
    const scrollPosition = preserveFocus ? { left: window.scrollX || 0, top: window.scrollY || 0 } : null;
    const focusId = focused?.id || null;
    const focusAttribute = focused && ['data-q-tier-tab', 'data-q-open-free', 'data-q-assist-poster']
      .find(attribute => focused.hasAttribute?.(attribute));
    const focusValue = focusAttribute ? focused.getAttribute(focusAttribute) : null;
    const focusDetails = focused?.tagName === 'SUMMARY' ? focused.parentElement : null;
    const selection = focused && typeof focused.selectionStart === 'number'
      ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null;
    const inviteMoreOpen = root.querySelector('.q-team-invite-more')?.open;
    const legacyOpen = root.querySelector('.q-team-legacy')?.open;
    const openSeeds = new Set(Array.from(root.querySelectorAll('[data-q-airdrop-seed][open]'))
      .map(element => element.getAttribute('data-q-airdrop-seed')));
    const t = (isLive ? state.team : store.state.team) || {};
    const rawRole = String(t.role || (t.teamId || t.id ? 'member' : 'none')).toLowerCase();
    const role = rawRole === 'captain' ? 'captain' : rawRole === 'member' ? 'member' : 'none';
    const roleLabel = role === 'captain' ? L('队长', 'Captain') : role === 'member' ? L('成员', 'Member') : '';
    const groupBound = isLive ? t.bindStatus === 'bound' : Boolean(t.tgGroupBound);
    // demo 模式下 store.state.team 字段名为 membersActive/tgGroupMembers（与 live 模式 Worker API 的
    // memberCount/tgMemberCount 命名不同但语义一致），此处按来源分别取值，避免演示模式下误显示为空「—」。
    const squadMemberCount = isLive ? t.memberCount : t.membersActive;
    const squadTgMemberCount = isLive ? t.tgMemberCount : t.tgGroupMembers;
    const activeTeamId = isLive ? String(t.teamId || '').trim() : (role !== 'none' ? String(t.id || '').trim() : '');
    const rawTeamName = role !== 'none' ? (t.name || activeTeamId) : '';
    const teamName = rawTeamName
      ? (!isLive && rawTeamName === 'A9 冒险战队' ? L('A9 冒险战队', 'A9 Squad') : rawTeamName)
      : (state.teamLoading
          ? L('战队同步中…', 'Syncing squad…')
          : state.teamError
            ? L('战队读取失败', 'Squad unavailable')
            : role === 'none' ? L('尚未加入战队', 'No squad yet') : L('A9 冲关小队', 'A9 Squad'));
    const refCode = getShareRef();
    const inviteLink = buildWebInviteLink(refCode, activeTeamId);
    const access = inviteState(inviteLink);
    const joinBusy = state.joiningInvite || state.inlineJoining;
    const inviteLabels = {
      connect: [L('连接钱包领取邀请码。', 'Connect for your invite code.'), L('连接钱包', 'Connect wallet')],
      verify: [L('验证钱包领取邀请码。', 'Verify for your invite code.'), L('验证钱包归属', 'Verify wallet')],
      loading: [L('正在读取战队和邀请码…', 'Loading your squad and invite code…')],
      retry: [L('邀请信息暂时无法读取。', 'Your invitation details are unavailable.'), L('重新读取', 'Try again')],
    };
    const shareCopy = activeTeamId
      ? L(
          `加入我的 A9 战队（#${activeTeamId}），一起冲关。`,
          `Join my A9 Squad (#${activeTeamId}) for Price-Unlock rounds.`
        )
      : L(
          '和我一起体验 A9 涨价解锁冲关。',
          'Join me for A9 Price-Unlock rounds.'
        );
    const referrerLabel = store.state.referral?.referrerId ? String(store.state.referral.referrerId) : '';
    const alreadyInInvited = Boolean(
      state.inviteTeamId && activeTeamId && activeTeamId.toUpperCase() === state.inviteTeamId.toUpperCase()
    );
    const promoDisplay = isLive
      ? formatEstimatedA9(state.promo?.claimableRaw ?? state.promo?.availableRaw)
      : fmtExactA9(store.state.user.promoClaimableA9);
    const refCount = finiteOrNull(state.stakeRefs?.count);

    const chestsData = state.chestsData || {};
    const freeChests = Array.isArray(chestsData.freeChests) ? chestsData.freeChests : [];
    const freeTierSource = chestsData.freeTiers ?? store.state.round?.chestMall?.freeTiers;
    const freeTiersCfg = Array.isArray(freeTierSource) ? freeTierSource : [];
    const openEnabled = config.isDemo || Boolean(store.state.round?.chestMall?.openEnabled === true && store.fundsEnabled);
    const captainPaid = Boolean(isLive ? t.captainVaultPaid : chestsData.captainVaultPaid || chestsData.foundingBonusPaid);
    const tierKey = (ch) => `${String(ch.tier || '').toLowerCase()}:${ch.slotIndex ?? 1}`;
    const configuredKeys = new Set(freeTiersCfg.map(tierKey));
    const chestsByTier = new Map(freeChests.map((ch) => [tierKey(ch), ch]));
    const displayTiers = [
      ...freeTiersCfg.map((spec) => ({
        ...spec,
        ...(isLive ? { status: 'UNKNOWN', chestId: null, id: null, canOpen: false,
          currentAssists: null, currentVolumeNano: null, currentVolumeGram: null, currentTgMembers: null } : {}),
        ...chestsByTier.get(tierKey(spec)),
      })),
      ...freeChests.filter((ch) => !configuredKeys.has(tierKey(ch))),
    ];

    root.innerHTML = `
      <div class="q-view${query.inviteOnly ? ' q-team-invite-view' : ''}" id="quest-team-view" data-team-role="${escapeHtml(role)}">
        ${state.inviteTeamId && !state.inviteDismissed ? `
          <section class="q-card" id="q-team-invite-card" data-invite-team="${escapeHtml(state.inviteTeamId)}">
            <div class="q-card-h">
              <h3>${qIcon('team', 18)} ${L('收到战队邀请', 'Squad Invitation')}</h3>
              <span class="q-chip q-chip-blue">#${escapeHtml(state.inviteTeamId)}</span>
            </div>
            <div class="q-small q-muted" style="line-height:1.5;margin-bottom:10px;">
              ${alreadyInInvited ? L('你已加入这支战队。', 'You already belong to this squad.') : L('免费入队，无需锁仓。', 'Free to join without locking A9.')}
              ${!alreadyInInvited && referrerLabel ? ` ${L('邀请人', 'Invited by')} ${escapeHtml(referrerLabel)}` : ''}
            </div>
            ${state.inviteError ? `<div class="q-notice red" role="alert" style="margin-bottom:10px;">${escapeHtml(state.inviteError)}</div>` : ''}
            <div class="q-btn-row">
              <button class="q-btn q-btn-blue q-btn-sm q-grow" id="q-confirm-invite-join" type="button" ${joinBusy ? 'disabled' : ''}>
                ${state.joiningInvite
                  ? L('加入中…', 'Joining…')
                  : alreadyInInvited
                    ? L('已知晓', 'Got It')
                    : L('确认加入战队', 'Confirm Join Squad')}
              </button>
              <button class="q-btn q-btn-ghost q-btn-sm" id="q-dismiss-invite" type="button" ${joinBusy ? 'disabled' : ''}>${L('暂不', 'Later')}</button>
            </div>
          </section>
        ` : ''}

        <section class="q-hero q-hero--blue q-team-hero">
          <span class="q-corner-badge">${qIcon('team', 21)}</span>
          ${roleLabel || captainPaid ? `<div class="q-hero-top">
            ${roleLabel ? `<span class="q-cart-tag">${roleLabel}</span>` : ''}
            ${captainPaid ? `<span class="q-phase-pill">${L('建队奖励已发 3×T2', 'Founding reward: 3×T2')}</span>` : ''}
          </div>` : ''}
          <h2 class="q-hero-count">${escapeHtml(teamName)}</h2>
          ${state.teamError ? `<button type="button" class="q-btn q-btn-white is-blue q-btn-sm" id="q-team-retry">${qIcon('refresh', 15)} ${L('重试', 'Retry')}</button>` : ''}
        </section>
        <section class="q-card q-team-invite-panel${query.inviteOnly ? ' q-invite-details' : ''}" id="q-team-invite-panel" data-invite-state="${access}" aria-labelledby="q-invite-heading">
          <h3 id="q-invite-heading">${L('邀请好友', 'Invite friends')}</h3>
          ${access === 'ready' || access === 'code-only' ? `
            <dl class="q-invite-identity">
              ${activeTeamId ? `<div><dt>${L('战队', 'Squad')}</dt><dd>${escapeHtml(teamName)}</dd></div>` : ''}
              <div><dt>${isLive ? L('邀请码', 'Invite code') : L('演示邀请码', 'Demo invite code')}</dt><dd class="q-num">${escapeHtml(refCode.toUpperCase())}</dd></div>
            </dl>
            ${access === 'code-only' ? `
              <p class="q-invite-status" role="status">${L('当前环境无法生成邀请链接，可复制邀请码。', 'Invite links are unavailable here. You can copy your code.')}</p>
              <button class="q-btn q-btn-red q-btn-block" id="q-copy-code" type="button">${qIcon('copy', 15)} ${L('复制邀请码', 'Copy invite code')}</button>
            ` : `
            <button class="q-btn q-btn-red q-btn-block" id="q-share-invite" type="button">${qIcon('share', 16)} ${L('分享邀请', 'Share invite')}</button>
            <details class="q-team-invite-more" ${inviteMoreOpen ? 'open' : ''}>
              <summary>${L('更多邀请方式', 'More invite options')}</summary>
              <div class="q-btn-row q-team-invite-actions q-invite-controls">
              <button class="q-btn q-btn-ghost q-btn-sm q-grow" id="q-copy-invite" type="button">${qIcon('copy', 15)} ${L('复制链接', 'Copy link')}</button>
              ${activeTeamId ? `<button class="q-btn q-btn-ghost q-btn-sm q-grow" id="q-generate-squad-poster" type="button">${qIcon('team', 15)} ${L('生成招募海报', 'Create squad poster')}</button>` : ''}
              </div>
            </details>
            `}
            ${access === 'ready' && !activeTeamId ? `<p class="q-team-invite-note">${L('加入战队后可生成招募海报。', 'Join a squad to create its recruitment poster.')}</p>` : ''}
            <p class="q-team-invite-note">${L('好友购箱可获得冲关卡奖励。', 'Friends’ chest purchases may earn Quest Cards.')}</p>
          ` : `
            <p class="q-invite-status" role="status">${inviteLabels[access][0]}</p>
            ${access !== 'loading' ? `<button class="q-btn q-btn-red q-btn-block" id="${access === 'retry' ? 'q-invite-retry' : 'q-invite-wallet'}" type="button">${inviteLabels[access][1]}</button>` : ''}
          `}
        </section>

        <section class="q-card" id="team-commission-summary">
          <div class="q-card-h">
            <h3>${qIcon('gift', 18)} ${L('冲关卡返佣', 'Quest Card referrals')}</h3>
            <a class="q-chip q-chip-green" href="#/rewards" style="text-decoration:none;">${L('查看金库', 'View in Vault')} ›</a>
          </div>
          <div class="q-grid2">
            <details class="q-stat q-team-legacy" ${legacyOpen ? 'open' : ''}>
              <summary>${L('以往返佣', 'Past referral rewards')}</summary>
              <b class="q-num">${escapeHtml(promoDisplay)}</b>
            </details>
            <div class="q-stat">
              <small>${L('冲关卡返佣记录', 'Quest Card referral records')}</small>
              <b class="q-num">${refCount === null ? '—' : fmtIntOrDash(refCount)}</b>
            </div>
          </div>
          <a class="q-small" href="#/round?stage=warmup">${L('前往下关预热', 'Go to next warm-up')} ›</a>
        </section>

        <section class="q-card" id="q-captain-tg-card">
          <div class="q-card-h">
            <h3><span class="q-badge blue">${qIcon('team', 16)}</span> ${role === 'none' ? L('加入或创建战队', 'Join or create a squad') : L('战队与电报群', 'Squad & Telegram group')}</h3>
            ${role === 'none' ? '' : `<span class="q-chip ${groupBound ? 'q-chip-green' : ''}">${groupBound ? L('群已核验', 'Group verified') : isLive && !t.bindStatus ? L('待同步', 'Pending sync') : t.bindStatus === 'verifying' ? L('核验中', 'Verifying') : L('待绑定', 'Unbound')}</span>`}
          </div>
          ${role === 'none' ? '' : `
            <div class="q-team-group-stats">
              <div class="q-ledger-row">
                <span class="q-badge ink">${qIcon('team', 16)}</span>
                <div class="q-ledger-main"><b>${L('战队成员', 'Squad members')}</b></div>
                <div class="q-ledger-val"><b>${fmtIntOrDash(squadMemberCount)}</b></div>
              </div>
              <div class="q-ledger-row">
                <span class="q-badge ${groupBound ? 'green' : 'ink'}">${qIcon(groupBound ? 'check' : 'clock', 16)}</span>
                <div class="q-ledger-main"><b>${L('认证群人数', 'Verified group size')}</b><small>${groupBound ? L('已核验电报群', 'Verified Telegram group') : L('尚未核验', 'Not yet verified')}</small></div>
                <div class="q-ledger-val ${groupBound ? 'pos' : ''}"><b>${groupBound ? fmtIntOrDash(squadTgMemberCount) : '—'}</b></div>
              </div>
            </div>
          `}
          ${role === 'captain' && !captainPaid ? `<p class="q-team-group-note q-small q-muted">${L('群满 50 人且战队满 3 人，奖 3×T2 可交易卡。', 'Verified group 50+ & squad 3+ earn 3 tradable T2 cards.')}</p>` : ''}
          ${role === 'none' ? `
            <form id="q-join-team-form" style="margin-bottom:10px;">
              <div class="q-btn-row">
                <div class="q-amt-box q-grow" style="margin:0;">
                  <input id="q-join-team-input" name="teamId" type="text" aria-label="${L('战队编号', 'Squad ID')}" placeholder="TM-0001" maxlength="48" value="${escapeHtml(state.inlineTeamId)}" ${state.inlineJoinError ? 'aria-describedby="q-inline-join-error"' : ''} style="font-size:15px;font-weight:700;" ${joinBusy ? 'disabled' : ''} />
                </div>
                <button class="q-btn q-btn-ghost q-btn-sm" id="q-join-team-submit" type="submit" ${joinBusy ? 'disabled' : ''}>${state.inlineJoining ? L('加入中…', 'Joining…') : L('加入战队', 'Join')}</button>
              </div>
              ${state.inlineJoinError ? `<div id="q-inline-join-error" class="q-small" role="alert" style="color:var(--nt-red-ink);margin-top:6px;">${escapeHtml(state.inlineJoinError)}</div>` : ''}
            </form>
          ` : ''}
          <div class="q-btn-row">
            ${role === 'member'
              ? `<button class="q-btn q-btn-ghost q-btn-sm q-grow" id="q-open-bind-tg" type="button" disabled>${L('仅队长可绑定电报群', 'Captain Only')}</button>`
              : `<button class="q-btn q-btn-blue q-btn-sm q-grow" id="q-open-bind-tg" type="button">${role === 'captain' ? L('绑定 / 核验电报群', 'Bind / Verify TG Group') : L('创建战队并绑群', 'Create Squad & Bind TG')}</button>`}
            <a class="q-btn q-btn-ghost q-btn-sm" href="#/team/invite">${L('海报邀请', 'Poster')}</a>
          </div>
        </section>

        <div class="q-sec-t">${L('任务宝箱', 'Task Chests')}</div>
        <section class="q-card" id="q-free-ladder-card">
          <div class="q-card-h">
            <h3>${qIcon('chest', 18)} ${L('战队任务宝箱', 'Squad task chests')}</h3>
            ${openEnabled ? '' : `<span class="q-chip">${L('暂未开放', 'Closed')}</span>`}
          </div>
          ${state.chestsLoading ? `<div class="q-small q-muted" role="status">${L('任务同步中…', 'Syncing tasks…')}</div>`
            : state.chestsError ? `<div class="q-small q-muted" role="status">${L('任务宝箱读取失败，请重试。', 'Could not load task chests. Please retry.')} <button class="q-btn q-btn-ghost q-btn-sm" id="q-team-chests-retry" type="button">${L('重试', 'Retry')}</button></div>` : ''}
          ${displayTiers.length === 0 && !state.chestsLoading && !state.chestsError ? `
            <div class="q-small q-muted">${L('在 Telegram 小程序内查看任务。', 'Open the Telegram Mini App to view tasks.')}</div>
          ` : displayTiers.length === 0 ? '' : (() => {
            const defaultIdx = Math.max(0, displayTiers.findIndex((ch) => {
              const st = String(ch.status || 'LOCKED').toUpperCase();
              return st === 'READY' || ch.canOpen === true;
            }));
            const fallbackIdx = defaultIdx > 0 || String(displayTiers[0]?.status || '').toUpperCase() === 'READY'
              ? defaultIdx
              : Math.max(0, displayTiers.findIndex((ch) => !['OPENED', 'CLAIMED'].includes(String(ch.status || '').toUpperCase())));
            const activeIdx = (state.selectedTierIdx !== null && state.selectedTierIdx >= 0 && state.selectedTierIdx < displayTiers.length)
              ? state.selectedTierIdx
              : fallbackIdx;
            const ch = displayTiers[activeIdx] || displayTiers[0];
            const tier = String(ch.tier || 'bronze').toLowerCase();
            const chestStateKnown = !isLive || (!state.chestsLoading && !state.chestsError && Boolean(state.chestsData));
            const status = chestStateKnown ? String(ch.status || 'LOCKED').toUpperCase() : 'UNKNOWN';
            const isDone = status === 'OPENED' || status === 'CLAIMED';
            const chestId = ch.chestId || ch.id || '';
            const isReady = Boolean(chestStateKnown && chestId && (status === 'READY' || ch.canOpen === true));
            const rewardText = formatQuestCardReward(ch.rewardCards) || L('冲关卡奖励待同步', 'Card reward awaiting sync');
            const curA = finiteOrNull(ch.currentAssists);
            const reqA = finiteOrNull(ch.requiredAssists);
            const remainingAssists = curA !== null && reqA !== null ? Math.max(0, reqA - curA) : null;
            const minVolGram = rawToA9(ch.minVolumeNano) ?? finiteOrNull(ch.minVolumeGram);
            const curVolGram = rawToA9(ch.currentVolumeNano) ?? finiteOrNull(ch.currentVolumeGram);
            const minTg = finiteOrNull(ch.minTgMembers);
            const curTg = finiteOrNull(ch.currentTgMembers);
            const requirements = [
              renderRequirement(L('助力', 'Assists'), L('助力门槛', 'Assists required'), curA, reqA, fmtIntOrDash(curA), fmtIntOrDash(reqA)),
              renderRequirement(L('战队流水', 'Squad volume'), L('战队流水门槛', 'Volume required'), curVolGram, minVolGram, formatVolume(ch.currentVolumeNano, curVolGram), formatVolume(ch.minVolumeNano, minVolGram), 'GRAM'),
              renderRequirement(L('认证电报群人数', 'Verified group size'), L('认证电报群门槛', 'Verified group required'), curTg, minTg, fmtIntOrDash(curTg), fmtIntOrDash(minTg), L('人', 'members')),
            ].join('');
            return `
              ${displayTiers.length > 1 ? `
                <div class="q-tier-pills" role="tablist" aria-label="${L('切换任务宝箱阶位', 'Switch task chest tier')}">
                  ${displayTiers.map((item, idx) => {
                    const st = String(item.status || 'LOCKED').toUpperCase();
                    const done = st === 'OPENED' || st === 'CLAIMED';
                    const ready = Boolean(chestStateKnown && (item.chestId || item.id) && (st === 'READY' || item.canOpen === true));
                    return `<button type="button" role="tab" class="q-tier-pill${idx === activeIdx ? ' is-active' : ''}${ready ? ' is-ready' : done ? ' is-done' : ''}" data-q-tier-tab="${idx}" aria-selected="${idx === activeIdx ? 'true' : 'false'}">Lv.${idx + 1}</button>`;
                  }).join('')}
                </div>
              ` : ''}
              <div class="q-ladder">
                <div class="q-rung ${isDone ? 'done' : isReady ? 'ready' : ''}">
                  <div class="q-team-rung-header">
                    ${chestArtSvg(tier, 46)}
                    <div>
                      <b>${escapeHtml(L(ch.labelZh || ch.zh || ch.name || tier, ch.labelEn || ch.en || ch.name || tier))}</b>
                      <span class="q-rw q-num">${escapeHtml(rewardText)}</span>
                    </div>
                    ${isDone
                      ? `<span class="q-chip q-chip-green">${L('已领', 'Claimed')}</span>`
                      : isReady
                        ? `<button type="button" class="q-btn q-btn-red q-btn-sm" data-q-open-free="${escapeHtml(chestId)}" ${openEnabled && !state.openingFreeId ? '' : 'disabled'}>${L('开启', 'Open')}</button>`
                        : `<span class="q-chip">${status === 'UNKNOWN' ? L('待同步', 'Pending sync') : chestId && status !== 'LOCKED' ? L('进行中', 'In progress') : L('未解锁', 'Locked')}</span>`}
                  </div>
                  ${requirements ? `<div class="q-team-requirements">${requirements}</div>` : reqA === 0 ? `<p class="q-team-rung-note q-small q-muted">${L('免助力', 'No assists required')}</p>` : ''}
                  ${chestId && !isDone && remainingAssists !== null && remainingAssists > 0 ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm q-btn-block" data-q-assist-poster="${escapeHtml(chestId)}" data-q-assist-remaining="${remainingAssists}" data-q-assist-progress="${reqA > 0 ? Math.max(0, Math.min(100, (curA / reqA) * 100)) : ''}">${L('生成好友助力海报', 'Create Friend Assist Poster')}</button>` : ''}
                </div>
              </div>
            `;
          })()}
        </section>

        ${state.airdrops.length ? `<details class="q-card q-history" id="q-airdrop-draws-card" ${root.querySelector('#q-airdrop-draws-card')?.open ? 'open' : ''}>
          <summary class="q-history-summary">
            <span class="q-history-title">${qIcon('dice', 18)} ${L('每关等权空投', 'Stage airdrops')}</span>
            <span class="q-chip q-chip-blue q-num">${L('冲关卡', 'Quest Cards')}</span>
            <span class="q-history-chevron" aria-hidden="true">${qIcon('chevR', 15)}</span>
          </summary>
          <p class="q-team-group-note q-small q-muted">${L(`锁仓满 ${PROTOCOL_SPECS.minStakeA9} A9 入池，等权抽冲关卡。`, `Lock ${PROTOCOL_SPECS.minStakeA9} A9 to enter equal-odds Quest Card draws.`)}</p>
          ${state.airdrops.length === 0 ? `
            <div class="q-small q-muted">${state.loading ? L('开奖结果同步中…', 'Syncing draws…') : state.airdropError ? L('开奖结果读取失败', 'Draws unavailable') : L('暂无开奖记录', 'No draws yet')}</div>
          ` : `
            <div class="q-feed q-team-draws">
              ${state.airdrops.slice(0, 5).map((d) => {
                return `
                <div class="q-feed-i">
                  <span class="q-chip q-chip-blue">${L(`第 ${fmtIntOrDash(d.roundId)} 关`, `Stage ${fmtIntOrDash(d.roundId)}`)}</span>
                  <span class="q-amt q-num">${escapeHtml(formatPromoReward(d, d.prizeRaw))}</span>
                  <span class="q-who q-num">${escapeHtml(d.winnerWallet || '—')}</span>
                  ${d.seedHash ? `<details class="q-details" data-q-airdrop-seed="${escapeHtml(d.seedHash)}" ${openSeeds.has(String(d.seedHash)) ? 'open' : ''}><summary>${L('SHA-256 种子', 'SHA-256 seed')}</summary><code>${escapeHtml(d.seedHash)}</code></details>` : ''}
                </div>
              `;
              }).join('')}
            </div>
          `}
        </details>` : ''}

      </div>
    `;

    const executeJoin = async (targetTeamId, mode = 'invite') => {
      const normalized = normalizeTeamId(targetTeamId);
      if (!normalized || state.joiningInvite || state.inlineJoining) return;
      if (isLive && !verifiedWallet()) {
        tonConnect.openConnectModal(() => {
          if (seq === teamViewSeq && root.isConnected) void loadAll();
        });
        return;
      }
      const wallet = store.state.user.address;
      const session = getWalletSession();
      const isCurrent = () => seq === teamViewSeq && root.isConnected
        && wallet === store.state.user.address && session === getWalletSession();
      if (mode === 'invite') {
        state.joiningInvite = true;
        state.inviteError = '';
      } else {
        state.inlineJoining = true;
        state.inlineJoinError = '';
      }
      paint();
      try {
        const team = await joinTeam({
          teamId: normalized,
          walletAddress: wallet,
          userId: getEffectiveUserId(store.state.user),
          referrerId: store.state.referral?.referrerId || null,
        });
        if (!isCurrent()) return;
        A9Haptic.success();
        if (isLive) {
          state.team = team;
          state.teamError = false;
        } else {
          store.update((s) => {
            s.team.role = 'member';
            s.team.id = normalized;
            s.team.name = team.name || normalized;
            s.team.membersActive = team.memberCount;
            s.team.tgGroupBound = team.bindStatus === 'bound';
            s.team.tgGroupMembers = team.tgMemberCount;
          });
        }
        showToast(L(`已加入战队 #${normalized}`, `Joined Squad #${normalized}`));
        if (mode === 'invite') {
          state.inviteDismissed = true;
          state.joiningInvite = false;
          if (typeof _navigate === 'function') _navigate('/team', { replace: true });
        } else {
          state.inlineJoining = false;
          state.inlineTeamId = '';
        }
        paint();
        if (isLive) void loadAll();
      } catch (e) {
        if (!isCurrent()) return;
        const errMsg = formatTeamActionError(e, L('加入战队失败，请核对编号后重试', 'Failed to join squad. Check the ID and retry.'));
        if (mode === 'invite') {
          state.joiningInvite = false;
          state.inviteError = errMsg;
        } else {
          state.inlineJoining = false;
          state.inlineJoinError = errMsg;
        }
        paint();
        root.querySelector(mode === 'invite' ? '#q-confirm-invite-join' : '#q-join-team-input')?.focus?.({ preventScroll: true });
      }
    };

    const confirmInviteBtn = root.querySelector('#q-confirm-invite-join');
    if (confirmInviteBtn) {
      confirmInviteBtn.onclick = () => {
        if (state.joiningInvite || state.inlineJoining) return;
        if (alreadyInInvited) {
          state.inviteDismissed = true;
          if (typeof _navigate === 'function') _navigate('/team', { replace: true });
          paint();
          return;
        }
        void executeJoin(state.inviteTeamId, 'invite');
      };
    }

    const dismissInviteBtn = root.querySelector('#q-dismiss-invite');
    if (dismissInviteBtn) {
      dismissInviteBtn.onclick = () => {
        state.inviteDismissed = true;
        if (typeof _navigate === 'function') _navigate('/team', { replace: true });
        paint();
      };
    }

    const inlineForm = root.querySelector('#q-join-team-form');
    const inlineInput = root.querySelector('#q-join-team-input');
    if (inlineForm && inlineInput) {
      inlineInput.oninput = () => { state.inlineTeamId = inlineInput.value; };
      inlineForm.onsubmit = (ev) => {
        ev.preventDefault();
        if (state.joiningInvite || state.inlineJoining) return;
        state.inlineTeamId = inlineInput.value;
        const inputVal = normalizeTeamId(state.inlineTeamId);
        if (!isValidTeamId(inputVal)) {
          state.inlineJoinError = L('请输入有效战队编号（格式：TM- / TEAM- / G- / T- 开头，如 TM-0001）', 'Enter a valid Squad ID (e.g. TM-0001, TEAM-ALPHA)');
          paint();
          root.querySelector('#q-join-team-input')?.focus?.({ preventScroll: true });
          return;
        }
        void executeJoin(inputVal, 'inline');
      };
    }

    const retryBtn = root.querySelector('#q-team-retry');
    if (retryBtn) retryBtn.onclick = () => {
      state.loading = true;
      state.teamError = false;
      paint();
      void loadAll();
    };
    const chestRetry = root.querySelector('#q-team-chests-retry');
    if (chestRetry) chestRetry.onclick = () => void loadAll();
    const walletBtn = root.querySelector('#q-invite-wallet');
    if (walletBtn) walletBtn.onclick = () => tonConnect.openConnectModal();
    const codeBtn = root.querySelector('#q-copy-code');
    if (codeBtn) codeBtn.onclick = () => copyText(refCode.toUpperCase(), L('邀请码已复制', 'Invite code copied'));
    const copyBtn = root.querySelector('#q-copy-invite');
    if (copyBtn) {
      copyBtn.onclick = () => {
        if (!inviteLink) return;
        copyText(inviteLink, L('邀请链接已复制', 'Invite link copied'));
      };
    }

    const shareBtn = root.querySelector('#q-share-invite');
    if (shareBtn) {
      shareBtn.onclick = async () => {
        if (inviteState(inviteLink) !== 'ready') return;
        A9Haptic.light();
        try {
          if (A9TMA.isTelegram() && typeof window.Telegram?.WebApp?.openTelegramLink === 'function') {
            A9TMA.shareInvite(inviteLink, shareCopy);
          } else if (typeof navigator.share === 'function') {
            await navigator.share({ text: shareCopy, url: inviteLink });
          } else {
            await copyText(inviteLink, L('邀请链接已复制', 'Invite link copied'));
          }
        } catch (error) {
          if (error?.name !== 'AbortError') showToast(L('分享未完成，可点「复制链接」发送。', 'Could not share. Use Copy link to send your invitation.'), 'amber');
        }
      };
    }

    const squadPosterBtn = root.querySelector('#q-generate-squad-poster');
    if (squadPosterBtn) squadPosterBtn.onclick = () => void openViralPosterSheet({
      type: 'squad',
      context: { teamId: activeTeamId, teamName, memberCount: finiteOrNull(squadMemberCount) },
    });

    root.querySelectorAll('[data-q-assist-poster]').forEach((btn) => {
      btn.onclick = () => void openViralPosterSheet({
        type: 'assist',
        context: {
          chestId: btn.dataset.qAssistPoster,
          remainingFriends: Number(btn.dataset.qAssistRemaining),
          progressPct: btn.dataset.qAssistProgress === '' ? null : Number(btn.dataset.qAssistProgress),
        },
      });
    });

    const tierTabs = [...root.querySelectorAll('[data-q-tier-tab]')];
    tierTabs.forEach((btn, i) => {
      btn.onclick = () => {
        A9Haptic.light();
        const nextIdx = Number(btn.dataset.qTierTab);
        state.selectedTierIdx = nextIdx;
        paint();
        root.querySelector(`[data-q-tier-tab="${nextIdx}"]`)?.focus?.({ preventScroll: true });
      };
      btn.onkeydown = (ev) => {
        if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
        ev.preventDefault();
        const delta = ev.key === 'ArrowRight' ? 1 : -1;
        const nextIdx = (i + delta + tierTabs.length) % tierTabs.length;
        state.selectedTierIdx = nextIdx;
        paint();
        root.querySelector(`[data-q-tier-tab="${nextIdx}"]`)?.focus?.({ preventScroll: true });
      };
    });

    const inviteRetry = root.querySelector('#q-invite-retry');
    if (inviteRetry) inviteRetry.onclick = () => {
      state.loading = true;
      paint();
      void loadAll();
    };

    const bindTgBtn = root.querySelector('#q-open-bind-tg');
    if (bindTgBtn) bindTgBtn.onclick = () => {
      if (isLive && (!state.team?.teamId || state.team.role !== 'captain')) _navigate('/team/bind-tg');
      else openBindTgSheet();
    };

    root.querySelectorAll('[data-q-open-free]').forEach((btn) => {
      btn.onclick = async () => {
        const cid = btn.dataset.qOpenFree;
        if (!cid || state.openingFreeId) return;
        if (isLive && (!store.state.user.connected || !store.state.user.address)) {
          tonConnect.openConnectModal(() => void loadAll());
          return;
        }
        state.openingFreeId = cid;
        btn.disabled = true;
        try {
          const res = await openChestById(cid, store.state, store.state.user.address);
          showFreeChestReward(res);
          void loadAll();
        } catch (e) {
          showToast(e?.message || L('开启任务宝箱失败', 'Failed to open task chest'), 'error');
        } finally {
          state.openingFreeId = null;
          if (btn.isConnected) btn.disabled = !openEnabled;
        }
      };
    });
    if (focused) {
      let replacement = focused.isConnected ? focused : focusId
        ? Array.from(root.querySelectorAll('[id]')).find(element => element.id === focusId)
        : focusAttribute ? Array.from(root.querySelectorAll(`[${focusAttribute}]`)).find(element => element.getAttribute(focusAttribute) === focusValue)
          : null;
      if (!replacement && focusDetails) {
        const selector = focusDetails.id ? `#${focusDetails.id}`
          : focusDetails.classList?.contains('q-team-invite-more') ? '.q-team-invite-more'
            : focusDetails.classList?.contains('q-team-legacy') ? '.q-team-legacy' : null;
        replacement = selector ? root.querySelector(`${selector} > summary`) : null;
        if (!replacement && focusDetails.hasAttribute?.('data-q-airdrop-seed')) {
          const seed = focusDetails.getAttribute('data-q-airdrop-seed');
          replacement = Array.from(root.querySelectorAll('[data-q-airdrop-seed]'))
            .find(element => element.getAttribute('data-q-airdrop-seed') === seed)?.querySelector('summary');
        }
      }
      replacement?.focus?.({ preventScroll: true });
      if (selection && typeof replacement?.setSelectionRange === 'function') {
        try { replacement.setSelectionRange(...selection); } catch (_) {}
      }
    }
    if (scrollPosition && (window.scrollX !== scrollPosition.left || window.scrollY !== scrollPosition.top)) {
      window.scrollTo?.({ ...scrollPosition, behavior: 'instant' });
    }
  };

  const loadAll = async () => {
    const reqLoadSeq = ++loadSeq;
    const addr = store.state.user.connected ? store.state.user.address : null;
    const currentSession = getWalletSession();
    if (addr !== state.lastWallet || currentSession !== state.lastSession) {
      state.lastWallet = addr;
      state.lastSession = currentSession;
      state.selectedTierIdx = null;
      state.joiningInvite = false;
      state.inlineJoining = false;
      state.team = null;
      state.promo = null;
      state.stakeRefs = null;
      state.chestsData = null;
    }
    const readOwnTeam = isLive && verifiedWallet();
    const canReadPrivate = !isLive || readOwnTeam;
    const needsCode = readOwnTeam && !/^[A-Z0-9]{6}$/i.test(getShareRef());
    state.loading = readOwnTeam;
    state.teamLoading = readOwnTeam;
    state.teamError = false;
    state.chestsLoading = canReadPrivate;
    state.chestsError = false;
    state.chestsData = null;
    state.promo = null;
    state.stakeRefs = null;
    paint({ preserveFocus: true });
    const isCurrent = () => seq === teamViewSeq && reqLoadSeq === loadSeq && root.isConnected
      && (!isLive || (addr === (store.state.user.connected ? store.state.user.address : null)
        && currentSession === getWalletSession() && verifiedWallet() === readOwnTeam));
    const update = (promise, apply) => Promise.resolve(promise).then(
      value => { if (isCurrent()) { apply(value, null); paint({ preserveFocus: true }); } },
      error => { if (isCurrent()) { apply(null, error); paint({ preserveFocus: true }); } },
    );
    const pending = [
      update(fetchRoundAirdropDraws({ limit: 8 }), (value, error) => {
        state.airdropError = Boolean(error);
        state.airdrops = Array.isArray(value?.items) ? value.items : (Array.isArray(value) ? value : []);
      }),
    ];
    if (readOwnTeam) {
      const team = Promise.allSettled([fetchWalletTeam(addr)]).then(([teamRes]) => {
        if (!isCurrent()) return;
        state.team = teamRes.status === 'fulfilled' ? teamRes.value : null;
        state.teamError = teamRes.status === 'rejected';
        state.teamLoading = false;
        paint({ preserveFocus: true });
      });
      const identity = Promise.all([team, Promise.allSettled([needsCode ? fetchMe({ fresh: true }) : null])]).then(([, [meRes]]) => {
        if (!isCurrent()) return;
        const me = meRes.status === 'fulfilled' ? meRes.value : null;
        if (needsCode && me && me.walletKey === currentSession.walletKey
          && String(me.network) === String(currentSession.network) && /^[A-Z0-9]{6}$/i.test(me.referralCode)) {
          store.update(s => { s.user.referralCode = me.referralCode.toUpperCase(); });
        }
        if (!isCurrent()) return;
        state.loading = false;
        paint({ preserveFocus: true });
      });
      pending.push(
        identity,
        update(fetchPromoBalance(addr), value => { state.promo = value; }),
      );
    }
    if (canReadPrivate) {
      pending.push(
        update(fetchMyChests(), (value, error) => {
          state.chestsData = error ? null : value;
          state.chestsError = Boolean(error);
          state.chestsLoading = false;
        }),
        update(fetchMyStakeReferrals(30), value => { state.stakeRefs = value; }),
      );
    }
    await Promise.all(pending);
  };

  void loadAll();
}

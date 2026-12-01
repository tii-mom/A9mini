// 战队页：战队信息、6 位邀请码、邀请链接与海报入口。
import { t, both } from '../i18n.js';
import { escapeHtml, formatTime, shortAddress } from '../format.js';
import { badge, card, emptyBlock, errorBlock, errorText, kv, loadingBlock, sectionHead, table } from '../ui.js';
import { closedAction, closedReasonLine, guestBlock } from './shared.js';

function inviteBlock(ctx, code) {
  const { site, config } = ctx;
  const botHandle = config?.data?.botHandle || 'A9_TonBot';
  const link = code ? `${site.siteOrigin}/?ref=${encodeURIComponent(code)}` : '';
  const tgLink = code ? `https://t.me/${botHandle}?startapp=${encodeURIComponent(code)}` : `https://t.me/${botHandle}`;
  if (!code) {
    return `<p class="a9-hint">${escapeHtml(t('empty'))}</p>`;
  }
  return `<div class="a9-invite">
    <div class="a9-invite-code">
      <strong class="mono" data-invite-code>${escapeHtml(code)}</strong>
    </div>
    <div class="a9-invite-links">
      <label class="a9-field">
        <span>${escapeHtml(t('inviteLink'))}</span>
        <input type="text" readonly value="${escapeHtml(link)}" data-invite-link />
      </label>
      <div class="a9-actions">
        <button type="button" class="a9-btn a9-btn-ghost" data-action="copy-invite" data-copy="${escapeHtml(link)}">${escapeHtml(t('copy'))}</button>
        <a class="a9-btn a9-btn-ghost" href="${escapeHtml(tgLink)}" target="_blank" rel="noopener">${escapeHtml(t('openTelegram'))}</a>
      </div>
    </div>
    <p class="a9-hint">${escapeHtml(t('posterHint'))}</p>
  </div>`;
}

export function renderSquad(ctx) {
  const { lang, wallet, me, team, config } = ctx;
  const verified = wallet.status === 'verified';
  if (!verified) {
    return `${sectionHead(t('squadTitle'), t('squadSub'))}${card(guestBlock())}`;
  }
  const teamData = team?.data || null;
  const code = me?.data?.referralCode || null;
  const socialEnabled = Boolean(team || config?.data);
  const rows = teamData ? [
    [escapeHtml(t('teamCaptain')), `<span class="mono">${escapeHtml(shortAddress(teamData.captainWallet || '', { head: 8, tail: 6 }))}</span>`],
    [escapeHtml(t('teamMembers')), `<span class="mono">${escapeHtml(String(teamData.memberCount ?? 0))}</span>`],
    [escapeHtml(t('teamGroup')), teamData.tgGroupHandle ? `<span class="mono">@${escapeHtml(String(teamData.tgGroupHandle).replace(/^@/, ''))}</span>` : escapeHtml(t('empty'))],
    [escapeHtml(t('teamBind')), badge(teamData.bindStatus || '—', teamData.bindStatus === 'bound' ? 'green' : 'amber')],
    [escapeHtml(t('role') || 'Role'), badge(teamData.role === 'captain' ? t('teamCaptain') : 'member', teamData.role === 'captain' ? 'red' : 'neutral')],
  ] : [];

  const teamCard = card(`${sectionHead(t('myTeam'))}
    ${team === null ? loadingBlock()
      : team?.error && !team?.data ? errorBlock(errorText(team.error, lang), 'retry-squad')
        : (teamData
          ? `<p class="a9-team-name">${escapeHtml(teamData.name || '—')}</p>
             <dl class="a9-kpi-grid">
               ${kv(t('teamCaptain'), `<span class="mono">${escapeHtml(shortAddress(teamData.captainWallet || '', { head: 8, tail: 6 }))}</span>`)}
               ${kv(t('teamMembers'), `<span class="mono">${escapeHtml(String(teamData.memberCount ?? 0))}</span>`)}
               ${kv(t('teamGroup'), teamData.tgGroupHandle ? `<span class="mono">@${escapeHtml(String(teamData.tgGroupHandle).replace(/^@/, ''))}</span>` : escapeHtml(t('empty')))}
               ${kv(t('teamBind'), `<span class="mono">${escapeHtml(teamData.bindStatus || '—')}</span>`)}
             </dl>`
          : emptyBlock(t('noTeam')))}
    <div class="a9-actions">
      ${closedAction(both('加入战队', 'Join squad'), t('reasonTelegram'))}
    </div>
    ${closedReasonLine(t('reasonTelegram'))}`);

  const inviteCard = card(`${sectionHead(t('inviteCode'), null, `<span class="a9-stale">${escapeHtml(t('updatedAt'))}</span>`)}
    ${inviteBlock(ctx, code)}`, { className: 'a9-invite-card' });

  const verifyCard = card(`${sectionHead(t('tgVerify'), t('tgVerifyHint'))}
    <p class="a9-hint">${escapeHtml(t('teamJoinHint'))}</p>
    ${!socialEnabled ? emptyBlock(t('empty')) : ''}`);

  return `${sectionHead(t('squadTitle'), t('squadSub'))}${teamCard}${inviteCard}${verifyCard}`;
}

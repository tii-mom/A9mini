/**
 * Settings, common safeguards, and contract verification
 * Zero-Emoji + Real Bilingual Switcher + /rules Manual
 */

import { store } from '../store.js';
import { config } from '../config.js';
import { A9Haptic, A9TMA } from '../tma.js';
import { A9Audio } from '../audio.js';
import { showToast, openModal, closeModal, formatNum, copyText, escapeHtml } from '../components.js';
import { icon } from '../icons.js';
import { L, LANGUAGES } from '../i18n.js';
import { openChoiceSheet } from '../components.js';
import { tonConnect } from '../tonconnect.js';
import { renderCurrentRoute, getTheme, toggleTheme, applyHapticsPref, applyMotionPref } from '../app.js';
import { PROTOCOL_SPECS, formatRoundA9, fetchNotificationPrefs, updateNotificationPrefs, linkTelegramNotifications, getWalletSession } from '../data.js';
import { buildTonviewerUrl, shortAddress } from '../tx-ux.js';

let liveNotifCache = { fetched: false, settlementPush: null, error: null, saving: false };
let notificationWallet = null;
let settingsRenderSeq = 0;

/** 测试辅助：重置设置页通知偏好内存缓存，绝不接触持久化存储 */
export function resetLiveNotificationCacheForTest() {
  liveNotifCache = { fetched: false, settlementPush: null, error: null, saving: false };
  settingsRenderSeq = 0;
}

const RISK_STATES = [
  { id: '01', cat: 'wallet', titleZh: '钱包未连接或取消签名', titleEn: 'Wallet disconnected or signature declined', descZh: '重新连接钱包，核对交易后再签名。', descEn: 'Reconnect your wallet and review the transaction before signing.', actionZh: '核对钱包', actionEn: 'Check wallet' },
  { id: '02', cat: 'wallet', titleZh: '余额不足', titleEn: 'Insufficient balance', descZh: '锁仓至少需要 100 A9，另备 GRAM 支付网络费。', descEn: 'Lock at least 100 A9 and keep GRAM for network fees.', actionZh: '查看余额', actionEn: 'Check balance' },
  { id: '03', cat: 'wallet', titleZh: '交易还在确认', titleEn: 'Transaction pending', descZh: '打开交易记录查看状态，确认前请勿重复付款。', descEn: 'Check the transaction status before paying again.', actionZh: '查看交易状态', actionEn: 'Check transaction' },
  { id: '06', cat: 'quota', titleZh: '冲价期不能提前解押', titleEn: 'Early exit unavailable during the price push', descZh: '锁仓结束后不能加入或退出。结算后到金库查看。', descEn: 'Entry and exit close when locking ends. Check Vault after settlement.', actionZh: '查看结算规则', actionEn: 'Review settlement rules' },
  { id: '08', cat: 'quota', titleZh: '未通关会退回部分本金', titleEn: 'Partial principal refund on a miss', descZh: '头矿前 6 小时锁仓退回 95%，普通时段退回 90%。', descEn: 'Get back 95% for locks in the first 6 hours, or 90% for later locks.', actionZh: '查看退本', actionEn: 'Review refunds' },
  { id: '09', cat: 'quota', titleZh: '轮次长期未结算', titleEn: 'Round settlement delayed', descZh: '价格数据不足时暂停判定。7 天未结算可发起中止并取回全部本金。', descEn: 'Price checks pause when data is insufficient. After 7 days without settlement, you can end the round and recover your full principal.', actionZh: '查看保障', actionEn: 'Review safeguards' },
  { id: '12', cat: 'market', titleZh: '请验证钱包', titleEn: 'Verify your wallet', descZh: '连接钱包并验证归属后，可查看和管理自己的订单。', descEn: 'Connect and verify your wallet to manage your orders.', actionZh: '验证钱包', actionEn: 'Verify wallet' },
  { id: '14', cat: 'market', titleZh: '宝箱付款过期或异常', titleEn: 'Late or unmatched chest payment', descZh: '先查原订单。符合退款条件的付款扣除 0.03 GRAM 后原路退回。', descEn: 'Check the original order. Eligible refunds return to the paying wallet less 0.03 GRAM.', actionZh: '查看订单', actionEn: 'Review order' },
  { id: '16', cat: 'team', titleZh: '队长离队', titleEn: 'Leaving as captain', descZh: '请先把队长权限交给其他成员。', descEn: 'Transfer captaincy to another member first.', actionZh: '查看战队', actionEn: 'Review squad' },
  { id: '17', cat: 'team', titleZh: '换队等待期', titleEn: 'Squad switching cooldown', descZh: '换队或重建战队需等 7 天。', descEn: 'Wait 7 days before switching or recreating a squad.', actionZh: '查看换队规则', actionEn: 'Review switching rules' },
];

export function renderSettingsPage(root) {
  const { settings, user } = store.state;
  const curLangObj = LANGUAGES.find(l => l.code === settings.language) || LANGUAGES[0];
  const isDark = getTheme() === 'dark';
  const soundOn = A9Audio.isEnabled();
  const hapticsOn = settings.hapticsEnabled !== false;
  const reducedMotionOn = Boolean(settings.reducedMotion);
  const isDemo = config.isDemo;
  const walletKey = getWalletSession()?.walletKey || null;
  const hasSession = !isDemo && Boolean(walletKey);
  if (walletKey !== notificationWallet) {
    notificationWallet = walletKey;
    liveNotifCache = { fetched: false, settlementPush: null, error: null, saving: false };
  }
  const seq = ++settingsRenderSeq;

  const tgRealUser = !isDemo && hasSession ? (A9TMA.getUser?.() || null) : null;
  const tgVerifiedLive = !isDemo && hasSession && Boolean(liveNotifCache.telegramLinked);
  const tgStatusText = isDemo
    ? (user.tgBound ? L('已绑定', 'Bound') : L('去绑定', 'Bind'))
    : (tgVerifiedLive ? L('已核验', 'Verified') : L('待核验', 'Unverified'));
  const tgStatusCls = (isDemo ? user.tgBound : tgVerifiedLive) ? 'is-green' : 'is-amber';
  const tgSubText = isDemo
    ? (user.tgBound ? (user.username || '@demo') : L('宝箱商城与战队功能需绑定', 'Required for Chest Mall & Squad'))
    : (tgVerifiedLive
        ? (tgRealUser?.username || user.username || L('已通过 Telegram 安全身份核验', 'Verified via Telegram Mini App'))
        : L('Telegram 仅用于可选的私聊提醒', 'Telegram is optional for direct alerts'));

  const liveSettleActive = Boolean(hasSession && liveNotifCache.fetched && liveNotifCache.settlementPush === true);
  const hourlySubText = isDemo
    ? L('每小时达标结果', 'Hourly price-check results')
    : L('个人整点推送暂未开放', 'Personal hourly push is unavailable');
  const settleSubText = isDemo
    ? L('轮次结算与奖励解锁', 'Round results and reward unlocks')
    : (!hasSession
        ? L('连接并验证钱包后可查看提醒设置', 'Verify your wallet to view alert settings')
        : (liveNotifCache.saving
            ? L('正在保存设置…', 'Saving preference…')
            : (liveNotifCache.error
                ? L('提醒状态同步失败，轻点右侧开关重试', 'Sync failed — tap the switch to retry')
                : (!liveNotifCache.fetched
                    ? L('正在读取提醒设置…', 'Syncing alert preference…')
                    : (liveSettleActive
                        ? L('结算与领取提醒偏好已开启', 'Settlement & claim preference on')
                        : L('结算与领取提醒偏好已关闭', 'Settlement & claim preference off'))))));

  const isTestnet = (store.state.round?.protocolConfig?.network || config.network) === 'testnet';
  const envLabel = config.isDemo
    ? L('演示沙盒', 'DEMO SANDBOX')
    : isTestnet
      ? (store.fundsEnabled ? L('TON 测试网', 'TON TESTNET') : L('TON 测试网只读', 'TON TESTNET READ-ONLY'))
      : (store.fundsEnabled ? L('TON 主网', 'TON LIVE') : L('TON 主网只读', 'TON READ-ONLY'));

  root.innerHTML = `
    <div class="col-gap anim-page-enter">
      <div>
        <div class="sw-section-label">${L('提醒', 'Alerts')}</div>
        <div class="sw-menu-group">
          ${isDemo ? `<div class="sw-menu-row is-static">
            <span class="sw-row-icon is-amber" aria-hidden="true">${icon('bell', 16)}</span>
            <div class="sw-menu-left"><span class="sw-menu-title">${L('下轮开盘', 'Next Round Opening')}</span></div>
            <div class="a9-switch ${user.autoRenew ? 'on' : ''}" id="set-opening-demo" role="switch" aria-label="${L('下轮开盘', 'Next Round Opening')}" aria-checked="${Boolean(user.autoRenew)}" tabindex="0"></div>
          </div>` : ''}
          <div class="sw-menu-row is-static">
            <span class="sw-row-icon is-blue" aria-hidden="true">${icon('clock', 16)}</span>
            <div class="sw-menu-left">
              <span class="sw-menu-title">${L('整点冲价', 'Hourly Price Check')}</span>
              <span class="sw-menu-sub">${escapeHtml(hourlySubText)}</span>
            </div>
            <div class="sw-menu-right">
              ${isDemo
                ? `<div class="a9-switch ${settings.hourlyCandlePush ? 'on' : ''}" id="set-hourly-push-switch" aria-label="${L('整点冲价', 'Hourly price checks')}" data-pref="hourlyCandlePush" role="switch" aria-checked="${Boolean(settings.hourlyCandlePush)}" tabindex="0"></div>`
                : `<div class="a9-switch disabled" id="set-hourly-push-switch" role="switch" aria-checked="false" aria-disabled="true" aria-label="${L('整点冲价', 'Hourly price checks')}"></div>`}
            </div>
          </div>
          <div class="sw-menu-row is-static">
            <span class="sw-row-icon is-amber" aria-hidden="true">${icon('bell', 16)}</span>
            <div class="sw-menu-left">
              <span class="sw-menu-title">${L('结算与领取', 'Settlement & Claims')}</span>
              <span class="sw-menu-sub" id="set-settlement-push-sub">${escapeHtml(settleSubText)}</span>
            </div>
            <div class="sw-menu-right">
              ${isDemo
                ? `<div class="a9-switch ${settings.settlementPush ? 'on' : ''}" id="set-settlement-push-switch" aria-label="${L('结算与领取', 'Settlement and claims')}" data-pref="settlementPush" role="switch" aria-checked="${Boolean(settings.settlementPush)}" tabindex="0"></div>`
                : (!hasSession
                    ? `<div class="a9-switch disabled" id="set-settlement-push-switch" aria-label="${L('结算与领取', 'Settlement and claims')}" role="switch" aria-checked="false" aria-disabled="true"></div>`
                    : `<div class="a9-switch ${liveSettleActive ? 'on' : ''}${liveNotifCache.saving ? ' disabled' : ''}" id="set-settlement-push-switch" aria-label="${L('结算与领取', 'Settlement and claims')}" role="switch" aria-checked="${liveSettleActive}" aria-disabled="${liveNotifCache.saving ? 'true' : 'false'}" tabindex="0"></div>`)}
            </div>
          </div>
        </div>
        ${!isDemo && hasSession ? `<button type="button" class="btn btn-secondary" id="set-link-telegram" hidden>${L('关联 Telegram 通知身份', 'Link Telegram for notifications')}</button>` : ''}
        <p class="num-xs text-sec" style="margin:8px 4px 0;">${isDemo
          ? L('演示设置仅在本地生效。', 'Demo preferences apply locally.')
          : L('结算开关保存你的偏好。实际通知取决于服务是否开放。', 'The switch saves your preference. Delivery depends on service availability.')}</p>
      </div>

      <div>
        <div class="sw-section-label">${L('外观与语言', 'Appearance & Language')}</div>
        <div class="settings-theme-grid" role="group" aria-label="${L('选择界面主题', 'Select theme')}">
          <button type="button" class="theme-preview-card ${!isDark ? 'is-active' : ''}" data-pick-theme="light" aria-pressed="${!isDark}">
            <div class="theme-swatch-screen light-swatch" aria-hidden="true">
              <div class="swatch-bar-top"><span class="swatch-dot-red"></span><span class="swatch-pill"></span></div>
              <div class="swatch-card-mini"></div>
            </div>
            <div class="theme-card-foot">
              <strong>${L('雪白亮色', 'Crisp Light')}</strong>
              <span class="theme-check-dot">✓</span>
            </div>
          </button>
          <button type="button" class="theme-preview-card ${isDark ? 'is-active' : ''}" data-pick-theme="dark" aria-pressed="${isDark}">
            <div class="theme-swatch-screen dark-swatch" aria-hidden="true">
              <div class="swatch-bar-top"><span class="swatch-dot-red"></span><span class="swatch-pill"></span></div>
              <div class="swatch-card-mini"></div>
            </div>
            <div class="theme-card-foot">
              <strong>${L('石墨暗夜', 'Switch Dark')}</strong>
              <span class="theme-check-dot">✓</span>
            </div>
          </button>
        </div>

        <div class="sw-menu-group">
          <div class="sw-menu-row is-static">
            <span class="sw-row-icon is-blue" aria-hidden="true">${icon(soundOn ? 'volumeOn' : 'volumeOff', 16)}</span>
            <div class="sw-menu-left">
              <span class="sw-menu-title">${L('交互音效', 'Sound Effects')}</span>
            </div>
            <div class="sw-menu-right">
              <div class="a9-switch ${soundOn ? 'on' : ''}" id="set-sound-switch" aria-label="${L('交互音效', 'Sound effects')}" role="switch" aria-checked="${soundOn}" tabindex="0"></div>
            </div>
          </div>
          <div class="sw-menu-row is-static">
            <span class="sw-row-icon is-green" aria-hidden="true">${icon('bolt', 16)}</span>
            <div class="sw-menu-left">
              <span class="sw-menu-title">${L('触感震动', 'Haptic Feedback')}</span>
            </div>
            <div class="sw-menu-right">
              <div class="a9-switch ${hapticsOn ? 'on' : ''}" id="set-haptics-switch" aria-label="${L('触感震动', 'Haptic feedback')}" role="switch" aria-checked="${hapticsOn}" tabindex="0"></div>
            </div>
          </div>
          <div class="sw-menu-row is-static">
            <span class="sw-row-icon is-muted" aria-hidden="true">${icon('sliders', 16)}</span>
            <div class="sw-menu-left">
              <span class="sw-menu-title">${L('减弱动态效果', 'Reduce Motion')}</span>
              <span class="sw-menu-sub">${L('关闭开箱粒子、切页位移与脉冲动画', 'Disable chest particles, transitions & pulse animations')}</span>
            </div>
            <div class="sw-menu-right">
              <div class="a9-switch ${reducedMotionOn ? 'on' : ''}" id="set-reduced-motion-switch" aria-label="${L('减弱动态效果', 'Reduce motion')}" role="switch" aria-checked="${reducedMotionOn}" tabindex="0"></div>
            </div>
          </div>
          <button type="button" class="sw-menu-row" id="set-lang-row">
            <span class="sw-row-icon is-blue" aria-hidden="true">${icon('globe', 16)}</span>
            <div class="sw-menu-left">
              <span class="sw-menu-title">${L('界面语言', 'Language')}</span>
            </div>
            <div class="sw-menu-right">
              <span class="sw-menu-amount">${escapeHtml(curLangObj.label)}</span>
              <span class="sw-menu-arrow" aria-hidden="true">›</span>
            </div>
          </button>
        </div>
      </div>

      <div>
        <div class="sw-section-label">${L('账户与连接', 'Account & Connections')}</div>
        <div class="sw-menu-group">
          <button type="button" class="sw-menu-row" id="set-wallet-row">
            <span class="sw-row-icon is-red" aria-hidden="true">${icon('wallet', 16)}</span>
            <div class="sw-menu-left">
              <span class="sw-menu-title">${L('钱包管理', 'Manage Wallet')}</span>
              <span class="sw-menu-sub mono">${escapeHtml(user.connected ? (user.shortAddress || shortAddress(user.address) || user.address) : L('未连接 · TON Connect 2.0', 'Not connected · TON Connect 2.0'))}</span>
            </div>
            <div class="sw-menu-right">
              <span class="sw-menu-amount ${user.connected ? 'is-green' : 'is-amber'}">${user.connected ? L('已连接', 'Connected') : L('去连接', 'Connect')}</span>
              <span class="sw-menu-arrow" aria-hidden="true">›</span>
            </div>
          </button>
          <${isDemo ? 'button type="button" id="set-tg-row"' : 'div'} class="sw-menu-row${isDemo ? '' : ' is-static'}">
            <span class="sw-row-icon is-blue" aria-hidden="true">${icon('send', 16)}</span>
            <div class="sw-menu-left">
              <span class="sw-menu-title">${L('Telegram 身份核验', 'Telegram Identity')}</span>
              <span class="sw-menu-sub" id="set-tg-sub">${escapeHtml(tgSubText)}</span>
            </div>
            <div class="sw-menu-right">
              <span class="sw-menu-amount ${tgStatusCls}" id="set-tg-status">${tgStatusText}</span>
              ${isDemo ? '<span class="sw-menu-arrow" aria-hidden="true">›</span>' : ''}
            </div>
          </${isDemo ? 'button' : 'div'}>
        </div>
      </div>

      <div>
        <div class="sw-section-label">${L('协议与帮助', 'Protocol & Help')}</div>
        <div class="sw-menu-group">
          <a class="sw-menu-row" href="#/rules">
            <span class="sw-row-icon is-red" aria-hidden="true">${icon('book', 16)}</span>
            <div class="sw-menu-left">
              <span class="sw-menu-title">${L('规则与透明', 'Rules & Transparency')}</span>
              <span class="sw-menu-sub">${L('玩法与费用', 'Gameplay and fees')}</span>
            </div>
            <div class="sw-menu-right"><span class="sw-menu-arrow" aria-hidden="true">›</span></div>
          </a>
          <a class="sw-menu-row" href="#/rules#audit">
            <span class="sw-row-icon is-green" aria-hidden="true">${icon('shieldCheck', 16)}</span>
            <div class="sw-menu-left">
              <span class="sw-menu-title">${L('查看合约地址', 'Inspect Contracts')}</span>
              <span class="sw-menu-sub">${L('链上参数与退本保护', 'On-chain parameters and refund protection')}</span>
            </div>
            <div class="sw-menu-right"><span class="sw-menu-arrow" aria-hidden="true">›</span></div>
          </a>
          <a class="sw-menu-row" href="#/rules#matrix">
            <span class="sw-row-icon is-amber" aria-hidden="true">${icon('shieldAlert', 16)}</span>
            <div class="sw-menu-left">
              <span class="sw-menu-title">${L('常见问题与保障', 'Common Issues and Safeguards')}</span>
            </div>
            <div class="sw-menu-right"><span class="sw-menu-arrow" aria-hidden="true">›</span></div>
          </a>
          <a class="sw-menu-row" href="./privacy.html">
            <span class="sw-row-icon is-muted" aria-hidden="true">${icon('shield', 16)}</span>
            <div class="sw-menu-left"><span class="sw-menu-title">${L('隐私政策', 'Privacy Policy')}</span></div>
            <span class="sw-menu-arrow" aria-hidden="true">›</span>
          </a>
          <a class="sw-menu-row" href="./terms.html">
            <span class="sw-row-icon is-muted" aria-hidden="true">${icon('receipt', 16)}</span>
            <div class="sw-menu-left"><span class="sw-menu-title">${L('使用条款', 'Terms of Use')}</span></div>
            <span class="sw-menu-arrow" aria-hidden="true">›</span>
          </a>
        </div>
      </div>

      ${config.isDemo ? `<button class="btn btn-danger" id="btn-reset-demo" type="button">${icon('refresh', 15)} ${L('重置本地演示数据', 'Reset Demo Data')}</button>` : ''}

      <div>
        <div class="sw-section-label">${L('关于 A9', 'About A9')}</div>
        <section class="card sw-about-card">
          <div class="row-start" style="gap:12px;">
            <span class="sw-about-logo" aria-hidden="true"><img src="./assets/brand/apple-touch-icon.png" width="40" height="40" alt="A9" decoding="async" /></span>
            <div style="min-width:0;">
              <strong style="font-size:15px;font-weight:900;display:block;line-height:1.25;">A9</strong>
              <p class="num-xs text-sec" style="margin:3px 0 0;line-height:1.4;">${L('基于 TON 的非托管涨价解锁应用', 'Non-custodial Price-Unlock app on TON')}</p>
            </div>
          </div>
          <div class="grid-2" style="gap:8px;margin-top:11px;">
            <button type="button" class="btn btn-secondary btn-sm" id="set-open-web" style="width:100%;min-height:38px;">${icon('globe', 13)} ${L('官网 a9.lat', 'Website')}</button>
            <button type="button" class="btn btn-secondary btn-sm" id="set-open-x" style="width:100%;min-height:38px;">${icon('xBrand', 13)} @A9_Ton</button>
          </div>
        </section>
      </div>
      <div class="settings-version-strip">
        <span>A9 Protocol · ${PROTOCOL_SPECS.version}</span>
        <span>${escapeHtml(envLabel)}</span>
      </div>
    </div>
  `;

  root.querySelectorAll('[data-pick-theme]').forEach((btn) => {
    btn.onclick = (e) => {
      const target = btn.dataset.pickTheme;
      if (target === getTheme()) return;
      const next = toggleTheme(e);
      showToast(next === 'dark' ? L('已切换石墨暗夜主题', 'Switched to Switch Dark') : L('已切换雪白亮色主题', 'Switched to Crisp Light'));
    };
  });

  const walletRow = root.querySelector('#set-wallet-row');
  if (walletRow) walletRow.onclick = () => tonConnect.openConnectModal(renderCurrentRoute);
  const openWebBtn = root.querySelector('#set-open-web');
  if (openWebBtn) {
    openWebBtn.onclick = () => {
      A9Haptic.light();
      A9TMA.openExternalLink('https://a9.lat');
    };
  }
  const openXBtn = root.querySelector('#set-open-x');
  if (openXBtn) {
    openXBtn.onclick = () => {
      A9Haptic.light();
      A9TMA.openExternalLink('https://x.com/A9_Ton');
    };
  }
  const tgRow = root.querySelector('#set-tg-row');
  if (tgRow) {
    tgRow.onclick = () => {
      A9Haptic.success();
      store.update(s => { s.user.tgBound = !s.user.tgBound; });
      showToast(store.state.user.tgBound ? L('Telegram 已绑定', 'Telegram bound') : L('已模拟解绑 Telegram', 'Telegram unbound'));
      renderSettingsPage(root);
      try { root.querySelector('#set-tg-row')?.focus?.({ preventScroll: true }); } catch (_) {}
    };
  }
  const langRow = root.querySelector('#set-lang-row');
  if (langRow) {
    langRow.onclick = () => openChoiceSheet({
      title: L('选择界面语言', 'Select Language'),
      selected: settings.language,
      options: LANGUAGES.map(l => ({ value: l.code, label: l.label, sub: l.sub })),
      onSelect: (code) => {
        store.update(s => { s.settings.language = code; });
        showToast(`${L('已切换语言', 'Language')}: ${code}`);
        renderCurrentRoute();
      }
    });
  }
  const soundSw = root.querySelector('#set-sound-switch');
  if (soundSw) {
    const toggleSound = () => {
      A9Haptic.light();
      const on = A9Audio.toggle();
      soundSw.classList.toggle('on', on);
      soundSw.setAttribute('aria-checked', String(on));
      showToast(on ? L('触感交互音效已开启', 'Tactile UI Sound On') : L('交互音效已静音', 'Sound Muted'));
    };
    soundSw.onclick = toggleSound;
    soundSw.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleSound(); } };
  }
  const hapticsSw = root.querySelector('#set-haptics-switch');
  if (hapticsSw) {
    const toggleHaptics = () => {
      const next = applyHapticsPref(!(store.state.settings.hapticsEnabled !== false));
      hapticsSw.classList.toggle('on', next);
      hapticsSw.setAttribute('aria-checked', String(next));
      if (next) A9Haptic.light();
      showToast(next ? L('触感震动已开启', 'Haptic Feedback On') : L('触感震动已关闭', 'Haptic Feedback Off'));
    };
    hapticsSw.onclick = toggleHaptics;
    hapticsSw.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleHaptics(); } };
  }
  const motionSw = root.querySelector('#set-reduced-motion-switch');
  if (motionSw) {
    const toggleMotion = () => {
      A9Haptic.light();
      const next = applyMotionPref(!store.state.settings.reducedMotion);
      motionSw.classList.toggle('on', next);
      motionSw.setAttribute('aria-checked', String(next));
      showToast(next ? L('已开启减弱动态效果', 'Reduce Motion On') : L('已恢复标准动态效果', 'Standard Motion Restored'));
    };
    motionSw.onclick = toggleMotion;
    motionSw.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleMotion(); } };
  }
  if (isDemo) {
    const opening = root.querySelector('#set-opening-demo');
    if (opening) {
      const toggleOpening = () => {
        A9Haptic.tick();
        store.update(state => { state.user.autoRenew = !state.user.autoRenew; });
        opening.setAttribute('aria-checked', String(store.state.user.autoRenew));
        opening.classList.toggle('on', store.state.user.autoRenew);
      };
      opening.onclick = toggleOpening;
      opening.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          toggleOpening();
        }
      };
    }
    root.querySelectorAll('[data-pref]').forEach(el => {
      const togglePref = () => {
        A9Haptic.tick();
        const k = el.dataset.pref;
        const next = !store.state.settings[k];
        store.update(s => { s.settings[k] = next; });
        el.classList.toggle('on', next);
        el.setAttribute('aria-checked', String(next));
      };
      el.onclick = togglePref;
      el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); togglePref(); } };
    });
  } else if (hasSession) {
    const settleSw = root.querySelector('#set-settlement-push-switch');
    const settleSub = root.querySelector('#set-settlement-push-sub');
    const linkButton = root.querySelector('#set-link-telegram');
    const applyLiveUi = () => {
      if (seq !== settingsRenderSeq || root.isConnected === false || !settleSw || settleSw.isConnected === false) return;
      const curOn = Boolean(liveNotifCache.fetched && liveNotifCache.settlementPush === true);
      const tgStatus = root.querySelector('#set-tg-status'), tgSub = root.querySelector('#set-tg-sub');
      if (tgStatus) {
        const verified = liveNotifCache.telegramLinked === true;
        tgStatus.textContent = verified ? L('已核验', 'Verified') : L('待核验', 'Unverified');
        tgStatus.classList.toggle('is-green', verified);
        tgStatus.classList.toggle('is-amber', !verified);
        if (tgSub) tgSub.textContent = verified
          ? L('已通过 Telegram 安全身份核验', 'Verified via Telegram Mini App')
          : L('Telegram 仅用于可选的私聊提醒', 'Telegram is optional for direct alerts');
      }
      if (linkButton) {
        linkButton.hidden = liveNotifCache.telegramLinked !== false;
        linkButton.disabled = Boolean(liveNotifCache.saving);
      }
      if (settleSw.classList) {
        settleSw.classList.toggle('on', curOn);
        settleSw.classList.toggle('disabled', Boolean(liveNotifCache.saving));
      }
      settleSw.setAttribute?.('aria-checked', String(curOn));
      settleSw.setAttribute?.('aria-disabled', String(Boolean(liveNotifCache.saving || liveNotifCache.telegramLinked === false)));
      if (settleSub) {
        if (liveNotifCache.saving) {
          settleSub.textContent = L('正在保存设置…', 'Saving preference…');
        } else if (liveNotifCache.telegramLinked === false) {
          settleSub.textContent = L('该钱包尚无已关联的 Telegram 私聊', 'This wallet has no linked Telegram chat');
        } else if (liveNotifCache.error && liveNotifCache.settlementPush === null) {
          settleSub.textContent = L('提醒状态同步失败，请稍后重试', 'Failed to sync alert preference');
        } else if (!liveNotifCache.fetched) {
          settleSub.textContent = L('正在读取提醒设置…', 'Syncing alert preference…');
        } else {
          settleSub.textContent = curOn
            ? L('结算与领取提醒偏好已开启', 'Settlement & claim preference on')
            : L('结算与领取提醒偏好已关闭', 'Settlement & claim preference off');
        }
      }
    };

    const syncLivePrefs = () => {
      fetchNotificationPrefs()
        .then((res) => {
          if (walletKey !== getWalletSession()?.walletKey) return;
          const telegramLinked = Boolean(res?.tgUserId);
          const on = telegramLinked && res.settlementPush === true;
          liveNotifCache = { fetched: true, settlementPush: on, telegramLinked, error: null, saving: false };
          applyLiveUi();
        })
        .catch(() => {
          if (walletKey !== getWalletSession()?.walletKey) return;
          liveNotifCache = { fetched: true, settlementPush: null, error: 'SYNC_FAILED', saving: false };
          applyLiveUi();
        });
    };

    if (!liveNotifCache.fetched && !liveNotifCache.saving) {
      syncLivePrefs();
    }

    if (linkButton) linkButton.onclick = async () => {
      if (liveNotifCache.saving || walletKey !== getWalletSession()?.walletKey) return;
      const initData = A9TMA.getRawInitData();
      if (!initData) { showToast(L('请在 Telegram 小程序内打开此页后关联', 'Open this page inside the Telegram Mini App to link')); return; }
      liveNotifCache.saving = true;
      applyLiveUi();
      try {
        await linkTelegramNotifications(initData);
        if (walletKey !== getWalletSession()?.walletKey) return;
        liveNotifCache = { fetched: false, settlementPush: null, telegramLinked: true, error: null, saving: false };
        syncLivePrefs();
        showToast(L('Telegram 身份已验证，可设置提醒并核验战队群', 'Telegram verified. You can set alerts and verify your Squad group.'));
      } catch (error) {
        if (walletKey !== getWalletSession()?.walletKey) return;
        liveNotifCache.saving = false;
        showToast(error?.message || L('关联失败，请重试', 'Link failed. Please retry.'));
        applyLiveUi();
      }
    };

    if (settleSw) {
      const toggleLiveSettle = async () => {
        if (liveNotifCache.saving || liveNotifCache.telegramLinked === false || walletKey !== getWalletSession()?.walletKey) return;
        if (!liveNotifCache.fetched || (liveNotifCache.error && liveNotifCache.settlementPush === null)) {
          liveNotifCache = { fetched: false, settlementPush: null, error: null, saving: false };
          applyLiveUi();
          syncLivePrefs();
          return;
        }
        A9Haptic.tick();
        const prev = Boolean(liveNotifCache.settlementPush);
        const next = !prev;
        liveNotifCache = { fetched: true, settlementPush: next, error: null, saving: true };
        applyLiveUi();
        try {
          const res = await updateNotificationPrefs({ settlementPush: next });
          if (walletKey !== getWalletSession()?.walletKey) return;
          const saved = Boolean(res?.settlementPush);
          liveNotifCache = { fetched: true, settlementPush: saved, error: null, saving: false };

          applyLiveUi();
          showToast(saved
            ? L('已开启轮次结算私聊提醒', 'Settlement DM alerts enabled')
            : L('已关闭轮次结算私聊提醒', 'Settlement DM alerts disabled'));
        } catch (e) {
          if (walletKey !== getWalletSession()?.walletKey) return;
          liveNotifCache = { fetched: true, settlementPush: prev, error: 'SAVE_FAILED', saving: false };
          applyLiveUi();
          showToast(e?.message || L('提醒设置保存失败，请重试', 'Failed to save alert preference'));
        }
      };
      settleSw.onclick = toggleLiveSettle;
      settleSw.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleLiveSettle(); } };
    }
  }
  const resetBtn = root.querySelector('#btn-reset-demo');
  if (resetBtn) resetBtn.onclick = () => { A9Haptic.warning(); store.reset(); showToast(L('已恢复初始演示数据', 'Demo reset')); renderCurrentRoute(); };
}

export function renderRiskMatrix(root) {
  const isDemo = config.isDemo;
  let filter = 'all';
  const render = () => {
    const list = filter === 'all' ? RISK_STATES : RISK_STATES.filter(x => x.cat === filter);
    root.innerHTML = `
      <div class="col-gap anim-page-enter">
        ${isDemo ? `<p class="num-xs text-sec">${L('点击条目查看演示。', 'Select an item to preview it.')}</p>` : ''}

        <div class="seg-tabs">
          <button class="seg-tab ${filter === 'all' ? 'active' : ''}" data-rf="all" type="button">${L('全部', 'All')}</button>
          <button class="seg-tab ${filter === 'wallet' ? 'active' : ''}" data-rf="wallet" type="button">${L('钱包/链', 'Wallet')}</button>
          <button class="seg-tab ${filter === 'quota' ? 'active' : ''}" data-rf="quota" type="button">${L('轮次/冲价', 'Round')}</button>
          <button class="seg-tab ${filter === 'market' ? 'active' : ''}" data-rf="market" type="button">${L('宝箱商城', 'Mall')}</button>
          <button class="seg-tab ${filter === 'team' ? 'active' : ''}" data-rf="team" type="button">${L('战队', 'Squad')}</button>
        </div>

        <div class="check-list">
          ${list.map(item => `
            <div class="check-row" style="display:block;padding:10px 0;${isDemo ? 'cursor:pointer;' : ''}" ${isDemo ? `role="button" tabindex="0" data-sim-err="${item.id}"` : ''}>
              <div style="font-weight:700;font-size:13px;">${L(item.titleZh, item.titleEn)}</div>
              <div class="text-sec" style="font-size:12px;margin-top:3px;line-height:1.45;">${L(item.descZh, item.descEn)}</div>
            </div>
          `).join('')}
        </div>

        <div class="row-between num-xs" style="flex-wrap:wrap;gap:8px;padding-top:8px;border-top:1px solid var(--card-border);">
          <a class="sw-retry-link" href="#/rules#audit">${L('查看合约地址', 'Inspect Contracts')} ›</a>
          <a class="sw-retry-link" href="#/settings">${L('返回设置', 'Back to Settings')} ›</a>
        </div>
      </div>
    `;

    root.querySelectorAll('[data-rf]').forEach(b => {
      b.onclick = () => { A9Haptic.light(); filter = b.dataset.rf; render(); };
    });

    if (isDemo) {
      root.querySelectorAll('[data-sim-err]').forEach(card => {
        card.onclick = () => {
          A9Haptic.error();
          const item = RISK_STATES.find(x => x.id === card.dataset.simErr);
          const title = L(item.titleZh, item.titleEn);
          const desc = L(item.descZh, item.descEn);
          const action = L(item.actionZh, item.actionEn);
          openModal(`
            <div class="sheet-handle"></div>
            <div class="row-between">
              <span class="chip chip-muted">${L('演示', 'Demo')}</span>
            </div>
            <div class="row-start" style="font-size:16px;font-weight:700;">${icon('shieldAlert', 18, 'text-red')} ${escapeHtml(title)}</div>
            <div class="text-sec" style="font-size:12px;">${escapeHtml(desc)}</div>
            <button class="btn btn-primary" id="modal-resolve-btn" type="button">${icon('bolt', 15)} ${escapeHtml(action)}</button>
            <button class="btn btn-secondary" id="modal-close-btn" type="button">${L('关闭模拟弹窗', 'Close Simulation')}</button>
          `);
          document.getElementById('modal-resolve-btn').onclick = () => {
            closeModal();
            showToast(L('演示结束', 'Preview complete'));
          };
          document.getElementById('modal-close-btn').onclick = closeModal;
        };
      });
    }
  };
  render();
}

export function renderRiskAudit(root) {
  const { risk, round } = store.state;
  const cfg = round?.protocolConfig || {};
  const contracts = cfg.contracts || {};
  const network = cfg.network || config.network || 'mainnet';
  const rcAddr = contracts.roundController || null;
  const jettonAddr = contracts.a9JettonMaster || contracts.jettonMaster || null;
  const poolRemaining = formatRoundA9(round?.poolState?.poolRemainingRaw);
  const codeHash = cfg.roundControllerCodeHash || cfg.codeHash || null;
  const isDemo = config.isDemo;
  const hasContractAddr = Boolean(rcAddr);
  const adminRenounced = typeof contracts.adminRenounced === 'boolean'
    ? contracts.adminRenounced
    : (typeof cfg.adminRenounced === 'boolean' ? cfg.adminRenounced : null);
  const verifiedOnchain = !isDemo && hasContractAddr && (Boolean(round?.poolState?.dataAvailable) || adminRenounced === true);

  const formatSyncTime = (ts) => {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return L('待同步', 'Pending sync');
    const ms = n > 1e12 ? n : n * 1000;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return L('待同步', 'Pending sync');
    const pad = (x) => String(x).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
  };
  const lastSyncedLabel = isDemo
    ? L('演示数据', 'Demo Sandbox')
    : formatSyncTime(round?.lastSyncedAt || round?.updatedAt || round?.syncedAt || cfg?.syncedAt || null);

  const badgeHtml = isDemo
    ? `<span class="chip chip-muted">${L('演示', 'Demo')}</span>`
    : verifiedOnchain
      ? `<span class="chip chip-green">${escapeHtml(String(network).toUpperCase())}</span>`
      : `<span class="chip chip-amber">${L('待核验', 'Pending Verification')}</span>`;

  const adminHtml = isDemo || adminRenounced === true
    ? `<span class="mono text-green" style="font-weight:800;">${L('已弃权', 'Renounced')}</span>`
    : adminRenounced === false
      ? `<span class="mono num-xs text-amber">${L('尚未弃权', 'Not yet renounced')}</span>`
      : (hasContractAddr || Boolean(jettonAddr))
        ? `<span class="mono num-xs text-muted">${L('待链上核验', 'Awaiting on-chain verification')}</span>`
        : `<span class="mono num-xs text-muted">${L('待核验', 'Pending verification')}</span>`;

  const hasPoolRem = poolRemaining !== '—';

  const invariantsBoardHtml = `
    <section class="card card-hero" id="contract-verification">
      <div class="row-between" style="margin-bottom:8px;">
        <div class="card-title">${icon('shieldCheck', 16, hasContractAddr || isDemo ? 'text-green' : 'text-gold')} ${L('链上安全参数', 'On-Chain Security')}</div>
        ${badgeHtml}
      </div>
      <div class="check-list">
        <div class="check-row">
          <span class="text-sec">${L('管理员权限', 'Admin permissions')}</span>
          ${adminHtml}
        </div>
        <div class="check-row">
          <span class="text-sec">${L('轮次异常保护（7 天）', 'Round Abort Protection (7d)')}</span>
          <span class="mono" style="font-weight:700;">${L('轮次异常 7 天后可无损取回本金', '100% Principal Refund After 7d')}</span>
        </div>
        <div class="check-row">
          <span class="text-sec">${L('链上剩余奖池', 'On-Chain Pool Remaining')}</span>
          <span class="mono ${hasPoolRem ? 'text-green' : 'text-muted'}" style="font-weight:800;">${hasPoolRem ? poolRemaining : L('待同步', 'Pending sync')}</span>
        </div>
        <div class="check-row">
          <span class="text-sec">${L('推广冲关卡发行规则', 'Promo Quest Card Issuance')}</span>
          <span class="mono" style="font-weight:700;">${L('按渠道、按卡档限量', 'Limits by channel and tier')}</span>
        </div>
        <div class="check-row">
          <span class="text-sec">${L('通关条件与奖金上限', 'Pass Line / Reward Cap')}</span>
          <span class="mono num-xs">${PROTOCOL_SPECS.passRequired}/${PROTOCOL_SPECS.passTotal} · ${PROTOCOL_SPECS.maxRewardMultiplier}×</span>
        </div>
        <div class="check-row">
          <span class="text-sec">${L('核验网络', 'Network')}</span>
          <span class="mono num-xs">${escapeHtml(String(network || 'mainnet'))}</span>
        </div>
        <div class="check-row">
          <span class="text-sec">${L('上次更新', 'Last Synced')}</span>
          <span class="mono num-xs">${escapeHtml(lastSyncedLabel)}</span>
        </div>
        <div class="check-row">
          <span class="text-sec">${L('轮次合约', 'Round contract')}</span>
          <span class="mono num-xs">${rcAddr ? escapeHtml(shortAddress(rcAddr)) : L('待公布', 'Pending publication')}</span>
        </div>
        ${jettonAddr ? `
          <div class="check-row">
            <span class="text-sec">${L('A9 代币合约', 'A9 token contract')}</span>
            <span class="mono num-xs">${escapeHtml(shortAddress(jettonAddr))}</span>
          </div>
        ` : ''}
        <div class="check-row">
          <span class="text-sec">${L('合约指纹', 'Contract fingerprint')}</span>
          <span class="mono num-xs">${codeHash ? escapeHtml(`${String(codeHash).slice(0, 10)}…${String(codeHash).slice(-6)}`) : L('可在 Tonviewer 核对', 'Verify directly on Tonviewer')}</span>
        </div>
      </div>
      <div class="grid-2" style="margin-top:10px;gap:8px;">
        ${rcAddr
          ? `<a class="btn btn-primary btn-sm" href="${escapeHtml(buildTonviewerUrl(rcAddr, network))}" target="_blank" rel="noopener noreferrer">${icon('external', 13)} ${L('Tonviewer 查主合约', 'Inspect on Tonviewer')}</a>
             <button class="btn btn-secondary btn-sm" id="btn-audit-copy-rc" type="button">${icon('copy', 13)} ${L('复制合约地址', 'Copy Address')}</button>`
          : `<a class="btn btn-secondary btn-sm" href="#/rules">${icon('book', 13)} ${L('规则与透明', 'Rules & Transparency')}</a>
             <a class="btn btn-secondary btn-sm" href="#/round">${icon('arrowLeft', 13)} ${L('返回冲关', 'Back to Quest')}</a>`}
      </div>
    </section>
  `;

  if (!config.isDemo) {
    root.innerHTML = `
      <div class="col-gap anim-page-enter">
        ${invariantsBoardHtml}
        <section class="card">
          <div class="row-between" style="margin-bottom:6px;">
            <div class="card-title">${icon('radar', 15, 'text-cyan')} ${L('结算记录', 'Settlement records')}</div>
            <span class="chip ${hasContractAddr ? 'chip-muted' : 'chip-amber'}">${hasContractAddr ? L('链上同步中', 'SYNCING') : L('待核验', 'Pending verification')}</span>
          </div>
          <p class="num-xs text-sec" style="margin:0;line-height:1.5;">${hasContractAddr
            ? L('打开 Tonviewer 查看结算交易。', 'Open Tonviewer to see settlement transactions.')
            : L('合约地址公布后，可查看链上结算。', 'Settlement records are available once the contract address is published.')}</p>
        </section>
        <div class="sw-menu-group">
          <a class="sw-menu-row" href="#/round">
            <div class="sw-menu-left"><span class="sw-menu-title">${L('返回冲关', 'Back to Quest')}</span></div>
            <div class="sw-menu-right"><span class="sw-menu-arrow" aria-hidden="true">›</span></div>
          </a>
          <a class="sw-menu-row" href="#/settings">
            <div class="sw-menu-left"><span class="sw-menu-title">${L('返回设置', 'Back to Settings')}</span></div>
            <div class="sw-menu-right"><span class="sw-menu-arrow" aria-hidden="true">›</span></div>
          </a>
        </div>
      </div>`;
    const cp = root.querySelector('#btn-audit-copy-rc');
    if (cp && rcAddr) cp.onclick = () => copyText(rcAddr, L('已复制轮次合约地址', 'Copied round contract address'));
    return;
  }

  const events = [
    { time: '12:00 UTC', target: L('第 12 时段收盘定盘', 'Slot #12 hourly seal'), detail: L('1 小时均价 · 0.12%', 'Hourly average · 0.12%'), result: 'VERIFIED', cls: 'chip-green' },
    { time: '08:00 UTC', target: L('奖池合约余额校验', 'Reward pool balance check'), detail: poolRemaining, result: 'PASS', cls: 'chip-green' },
    { time: '00:00 UTC', target: L('核对轮次结算', 'Check round settlement'), detail: L('模拟链上记录', 'Sample on-chain record'), result: 'AUDITED', cls: 'chip-blue' },
  ];
  root.innerHTML = `
    <div class="col-gap anim-page-enter">
      ${invariantsBoardHtml}
      <div class="card">
        <div class="row-between" style="margin-bottom:8px;">
          <div class="card-title">${icon('shieldCheck', 16, 'text-green')} ${L('行情与资金检查', 'Price and Funds Checks')}</div>
          <span class="chip chip-green">NOMINAL</span>
        </div>
        <div class="metric-strip cols-3" style="margin:0;padding:8px 0 0;border-bottom:0;">
          <div class="metric-cell"><span class="num-xs text-muted">${L('偏离度', 'Deviation')}</span><span class="num-md text-green">${risk.oracleDeviationPct ?? '—'}%</span></div>
          <div class="metric-cell"><span class="num-xs text-muted">${L('节点延迟', 'Latency')}</span><span class="num-md text-cyan">${risk.latencyMs ?? '—'}ms</span></div>
          <div class="metric-cell"><span class="num-xs text-muted">${L('资金校验', 'Funds')}</span><span class="num-md text-green">PASS</span></div>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><div class="card-title">${L('结算核对示例', 'Example settlement checks')}</div></div>
        <div>
          ${events.map(ev => `
            <div class="list-row">
              <div>
                <div class="num-xs text-muted mono">${escapeHtml(ev.time)}</div>
                <div style="font-weight:800;margin-top:1px;">${escapeHtml(ev.target)}</div>
                <div class="num-xs text-sec">${escapeHtml(ev.detail)}</div>
              </div>
              <span class="chip ${escapeHtml(ev.cls)}">${escapeHtml(ev.result)}</span>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;
  const cp = root.querySelector('#btn-audit-copy-rc');
  if (cp && rcAddr) cp.onclick = () => copyText(rcAddr, L('已复制轮次合约地址', 'Copied round contract address'));
}

export function renderNotFoundPage(root) {
  root.innerHTML = `
    <div class="col-gap anim-page-enter">
      <div class="card empty-state">
        <div class="icon-badge red" style="width:46px;height:46px;border-radius:13px;">${icon('shieldAlert', 22)}</div>
        <div class="num-xl" style="margin-top:4px;">404</div>
        <div class="text-sec" style="font-size:12px;">${L('该页面不存在或路由链接已失效', 'This page was not found or the link has expired')}</div>
        <button class="btn btn-primary btn-sm" style="margin-top:8px;" data-nav="/round" type="button">${icon('arrowLeft', 14)} ${L('返回冲关', 'Back to Quest')}</button>
      </div>
      <div class="sw-menu-group">
        <a class="sw-menu-row" href="#/round">
          <div class="sw-menu-left"><span class="sw-menu-title">${L('进入冲关', 'Enter Quest')}</span></div>
          <div class="sw-menu-right"><span class="sw-menu-arrow" aria-hidden="true">›</span></div>
        </a>
        <a class="sw-menu-row" href="#/market">
          <div class="sw-menu-left"><span class="sw-menu-title">${L('前往宝箱商城', 'Go to Chest Mall')}</span></div>
          <div class="sw-menu-right"><span class="sw-menu-arrow" aria-hidden="true">›</span></div>
        </a>
      </div>
    </div>
  `;
}

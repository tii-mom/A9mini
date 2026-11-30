import {
  PROTOCOL_SPECS,
  CHAIN_TELEMETRY,
  SAMPLE_ROUNDS,
  STATE_LABELS,
  ECOSYSTEM_PILLARS,
  GAS_ROWS,
  I18N,
} from './data.js';

const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const ICONS = {
  flag: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
  vault: '<rect x="3" y="4.5" width="18" height="15" rx="3.5"/><circle cx="12" cy="12" r="3.4"/><path d="M12 8.6V7.4M15.4 12h1.2M7 19.5V21M17 19.5V21"/>',
  market: '<path d="M3.5 9.5L5.2 4.5h13.6l1.7 5"/><path d="M3.5 9.5a2.5 2.5 0 0 0 5 0 2.5 2.5 0 0 0 5 0 2.5 2.5 0 0 0 5 0"/><path d="M5 11.5V20h14v-8.5"/><path d="M9.5 20v-5h5v5"/>',
  team: '<circle cx="9" cy="8" r="3.3"/><path d="M3 20a6 6 0 0 1 12 0"/><circle cx="17.2" cy="9" r="2.6"/><path d="M15.8 14.3A5 5 0 0 1 21 19.5"/>',
};

function iconSvg(name, size = 22) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

const state = {
  lang: localStorage.getItem('a9_official_lang') === 'en' ? 'en' : 'zh',
  theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  selectedRoundId: 3,
  selectedCandleIdx: null,
  simRefundRatio: 0.95, // 0.95 (First 6H -5%) | 0.90 (6H-24H -10%) | 0.85 (Early Exit -15%)
  simUnlockTier: '0.2', // '0.2' | 'cashout' | '0.6' | '0.77' | '1.0'
  wasCapped: false,
  lastSandboxPass: true,
  activeNavSection: 'observatory',
  lastModalTrigger: null,
  modalTimer: null,
  previousOverflow: null,
  drawerPrevOverflow: null,
};

const sandboxStamps = Array.from(
  { length: PROTOCOL_SPECS.passTotal },
  (_, index) => index < PROTOCOL_SPECS.passRequired,
);

const $ = (sel) => document.querySelector(sel);

function setText(sel, val) {
  const el = $(sel);
  if (el) el.textContent = val;
  return el;
}

function t(key) {
  return I18N[state.lang][key] ?? key;
}

function stateBadgeClass(roundState) {
  if (roundState === 'SUCCEEDED') return 'pass';
  if (roundState === 'FAILED_PERMANENT') return 'burn';
  if (roundState === 'UNOPENED') return 'upcoming';
  return 'live';
}

function formatUsd(val) {
  if (val === null || val === undefined) return t('targetTbd');
  return `$${val.toFixed(val >= 0.1 ? 2 : 4)}`;
}

/* ==========================================================================
   DATA AWAKENING — Ease-Out Count-Up
   ========================================================================== */
function animateCounter(el) {
  const target = Number(el.dataset.countTarget);
  if (!Number.isFinite(target) || el.dataset.awakened === '1') return;
  el.dataset.awakened = '1';
  const suffix = el.dataset.countSuffix || '';
  const fmt = new Intl.NumberFormat('en-US');

  if (prefersReducedMotion) {
    el.textContent = `${fmt.format(target)}${suffix}`;
    return;
  }

  const duration = 900;
  const start = performance.now();
  function frame(now) {
    const progress = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = Math.round(target * eased);
    el.textContent = `${fmt.format(current)}${suffix}`;
    if (progress < 1) requestAnimationFrame(frame);
    else el.textContent = `${fmt.format(target)}${suffix}`;
  }
  requestAnimationFrame(frame);
}

function setupDataAwakening() {
  const counters = document.querySelectorAll('[data-count-target]');
  if (!('IntersectionObserver' in window)) {
    counters.forEach(animateCounter);
    return;
  }
  const observer = new IntersectionObserver((entries, obs) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        animateCounter(entry.target);
        obs.unobserve(entry.target);
      }
    });
  }, { threshold: 0.25 });
  counters.forEach((el) => observer.observe(el));
}

/* ==========================================================================
   NAV & SCROLL SPY
   ========================================================================== */
function updateNavActive(sectionId) {
  const nav = $('#desktop-nav');
  if (!nav) return;
  const targetId = sectionId === 'ledger' ? 'ecosystem' : sectionId;
  state.activeNavSection = targetId;
  nav.querySelectorAll('a[data-section]').forEach((link) => {
    link.classList.toggle('is-active', link.dataset.section === targetId);
  });
}

function setupScrollSpy() {
  const sections = ['observatory', 'unlock', 'allocation', 'ecosystem', 'ledger']
    .map((id) => document.getElementById(id))
    .filter(Boolean);
  if (!('IntersectionObserver' in window) || sections.length === 0) return;

  const spy = new IntersectionObserver((entries) => {
    const visible = entries
      .filter((e) => e.isIntersecting)
      .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
    if (visible.length > 0) updateNavActive(visible[0].target.id);
  }, { rootMargin: '-24% 0px -56% 0px', threshold: [0.1, 0.35] });

  sections.forEach((sec) => spy.observe(sec));
}

/* ==========================================================================
   THEME & I18N
   ========================================================================== */
function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  try {
    localStorage.setItem('a9_official_theme', state.theme);
  } catch {}
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', state.theme === 'dark' ? '#121318' : '#F4F5F8');
  const toggleBtn = $('#theme-toggle');
  if (toggleBtn) toggleBtn.setAttribute('aria-pressed', String(state.theme === 'dark'));
  setText('#theme-label', state.theme === 'dark' ? t('themeToLight') : t('themeToDark'));
}

function applyI18n() {
  document.documentElement.lang = state.lang === 'zh' ? 'zh-CN' : 'en';
  document.title = t('pageTitle');
  try {
    localStorage.setItem('a9_official_lang', state.lang);
  } catch {}
  setText('#lang-toggle', state.lang === 'zh' ? 'EN' : '中文');

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    const val = I18N[state.lang][key];
    if (typeof val === 'string') el.textContent = val;
  });

  applyTheme();
  renderHeroFocal();
  renderRoundTabs();
  renderObservatoryDetail();
  renderSandbox(false);
  renderGasTable();
  renderStages();
  renderEcosystem();
  renderLedger();
  updateSimulator();
}

/* ==========================================================================
   CORE RENDERERS
   ========================================================================== */
function renderHeroFocal() {
  const sample = SAMPLE_ROUNDS[SAMPLE_ROUNDS.length - 1];
  if (!sample) return;
  const pct = Math.min(100, Math.round((sample.qualified / PROTOCOL_SPECS.passRequired) * 1000) / 10);
  setText('#focal-corridor', `${sample.multiplier} ${t('focalCorridorSuffix')}`);
  setText('#focal-target', formatUsd(sample.targetPrice));
  setText('#focal-twap', formatUsd(sample.latestTwap));
  setText('#focal-progress-text', `${sample.qualified} / ${PROTOCOL_SPECS.passRequired}`);
  setText('#focal-pool', `${sample.poolA9} A9`);
  const barEl = $('#focal-progress-bar');
  if (barEl) barEl.style.width = `${pct}%`;
}

function renderRoundTabs() {
  const container = $('#round-tabs');
  if (!container) return;
  container.innerHTML = '';
  SAMPLE_ROUNDS.forEach((round) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const selected = round.id === state.selectedRoundId;
    btn.className = `round-tab${selected ? ' is-selected' : ''}`;
    btn.dataset.state = round.state;
    btn.setAttribute('aria-pressed', String(selected));
    const tag = String(round.id).padStart(2, '0');
    const title = state.lang === 'zh' ? `第 ${tag} 轮` : `Round ${tag}`;
    const status = STATE_LABELS[round.state][state.lang];
    btn.innerHTML = `
      <span class="round-tab-top">
        <strong class="mono">${title}</strong>
        <span class="status-badge ${stateBadgeClass(round.state)}">${status}</span>
      </span>
      <span class="round-tab-meta mono">${round.multiplier} · ${formatUsd(round.targetPrice)} · ${round.qualified}/${PROTOCOL_SPECS.passTotal}</span>
    `;
    btn.addEventListener('click', () => {
      state.selectedRoundId = round.id;
      state.selectedCandleIdx = null;
      renderRoundTabs();
      renderObservatoryDetail();
    });
    container.appendChild(btn);
  });
}

function renderObservatoryDetail() {
  const round = SAMPLE_ROUNDS.find((r) => r.id === state.selectedRoundId) || SAMPLE_ROUNDS[SAMPLE_ROUNDS.length - 1];
  if (!round) return;
  const tag = String(round.id).padStart(2, '0');
  setText('#obs-round-title', state.lang === 'zh' ? `第 ${tag} 轮（${round.multiplier}）` : `ROUND ${tag} (${round.multiplier})`);

  const statusEl = $('#obs-round-status');
  if (statusEl) {
    statusEl.textContent = STATE_LABELS[round.state][state.lang];
    statusEl.className = `status-badge ${stateBadgeClass(round.state)}`;
  }

  setText('#obs-target', formatUsd(round.targetPrice));
  setText('#obs-twap', round.latestTwap !== null ? formatUsd(round.latestTwap) : '—');
  setText('#obs-qualified', `${round.qualified} / ${PROTOCOL_SPECS.passTotal}`);

  const stampGrid = $('#stamp-grid');
  if (!stampGrid) return;
  stampGrid.innerHTML = '';
  round.candles.forEach((c) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = state.selectedCandleIdx === c.index;
    const isThreshold = c.index === PROTOCOL_SPECS.passRequired;
    btn.dataset.slot = String(c.index);
    btn.className = `flag-tile ${c.status}${isActive ? ' is-active' : ''}${isThreshold ? ' is-threshold' : ''}`;
    btn.setAttribute('aria-pressed', String(isActive));
    const mark = c.status === 'hit' ? '✓' : c.status === 'miss' ? '×' : '·';
    btn.innerHTML = `<span class="flag-h mono">H${String(c.index).padStart(2, '0')}</span><span class="flag-m">${mark}</span>`;
    btn.addEventListener('click', () => {
      state.selectedCandleIdx = c.index;
      stampGrid.querySelectorAll('button[data-slot]').forEach((tile) => {
        const active = Number(tile.dataset.slot) === c.index;
        tile.classList.toggle('is-active', active);
        tile.setAttribute('aria-pressed', String(active));
      });
      const statusTxt = c.status === 'hit'
        ? t('stampLegendHit')
        : c.status === 'miss'
          ? t('stampLegendMiss')
          : t('stampLegendPending');
      const priceTxt = c.price !== null ? formatUsd(c.price) : '—';
      setText('#stamp-inspector', `H${String(c.index).padStart(2, '0')} (${c.hour}) · TWAP ${priceTxt} · ${statusTxt}`);
    });
    stampGrid.appendChild(btn);
  });

  if (state.selectedCandleIdx === null) {
    setText('#stamp-inspector', t('stampHint'));
  }
}

function renderSandbox(animateTransition = true) {
  const grid = $('#sandbox-stamps');
  if (!grid) return;
  if (!grid.childElementCount) {
    sandboxStamps.forEach((_, index) => {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.innerHTML = '<span class="flag-h mono"></span><span class="flag-m" aria-hidden="true"></span>';
      tile.firstElementChild.textContent = `H${String(index + 1).padStart(2, '0')}`;
      tile.addEventListener('click', () => {
        sandboxStamps[index] = !sandboxStamps[index];
        renderSandbox(true);
      });
      grid.append(tile);
    });
  }

  Array.from(grid.children).forEach((tile, index) => {
    const hit = sandboxStamps[index];
    const isThreshold = index + 1 === PROTOCOL_SPECS.passRequired;
    tile.className = `flag-tile ${hit ? 'hit' : 'miss'}${isThreshold ? ' is-threshold' : ''}`;
    tile.lastElementChild.textContent = hit ? '✓' : '×';
    tile.setAttribute('aria-pressed', String(hit));
    tile.setAttribute('aria-label', `${tile.firstElementChild.textContent} · ${t(hit ? 'stampLegendHit' : 'stampLegendMiss')}`);
  });

  const qualified = sandboxStamps.filter(Boolean).length;
  const pass = qualified >= PROTOCOL_SPECS.passRequired;
  setText('#sandbox-count', `${qualified} / ${PROTOCOL_SPECS.passTotal}`);
  setText('#sandbox-verdict', t(pass ? 'sandboxPass' : 'sandboxFail'));

  const resEl = $('#sandbox-result');
  if (resEl) {
    resEl.dataset.outcome = pass ? 'pass' : 'fail';
    if (animateTransition && !prefersReducedMotion && pass !== state.lastSandboxPass) {
      resEl.classList.remove('is-transitioning');
      void resEl.offsetWidth;
      resEl.classList.add('is-transitioning');
    }
  }
  state.lastSandboxPass = pass;

  const resetBtn = $('#sandbox-reset');
  if (resetBtn) resetBtn.disabled = qualified === 0;
}

/* ==========================================================================
   SIMULATOR — 3-tier refund + 5-tier custom radiogroup + 5x cap damping feedback
   ========================================================================== */
function syncMultiplierPresetButtons(principal, rawAssumed) {
  document.querySelectorAll('[data-reward-mult]').forEach((btn) => {
    const mult = Number(btn.dataset.rewardMult) || 0;
    const isMatch = principal > 0 && Math.round(principal * mult) === rawAssumed;
    btn.classList.toggle('is-active', isMatch);
    btn.setAttribute('aria-pressed', String(isMatch));
  });
}

function updateSimulator() {
  const stakeInput = $('#sim-stake');
  const assumedInput = $('#sim-assumed-reward');
  if (!stakeInput) return;

  const minStake = PROTOCOL_SPECS.minStakeA9;
  const principal = Math.max(minStake, Math.floor(Number(stakeInput.value) || minStake));
  const tierRaw = String(state.simUnlockTier || '0.2');
  const isCashout = tierRaw === 'cashout';

  // 第 0 天 3 折急提：20% 秒提 + 80% × 30% = 44% 实拿，56% 销毁
  const instantRate = isCashout
    ? (PROTOCOL_SPECS.immediateUnlockPct + (100 - PROTOCOL_SPECS.immediateUnlockPct) * (PROTOCOL_SPECS.instantCashoutPct / 100)) / 100
    : (Number(tierRaw) || 0.2);

  const allowedRatios = new Set([0.95, 0.90, 0.85]);
  const refundRatio = allowedRatios.has(state.simRefundRatio) ? state.simRefundRatio : 0.95;
  const refundA9 = Math.floor(principal * refundRatio);
  const burnA9 = principal - refundA9;

  const maxCapReward = principal * PROTOCOL_SPECS.maxRewardMultiplier;
  const rawAssumed = Math.max(0, Math.floor(Number(assumedInput?.value) || 0));
  const isCapped = rawAssumed > maxCapReward;
  const effectiveReward = Math.min(maxCapReward, rawAssumed);
  const unlockedReward = Math.floor(effectiveReward * instantRate);
  const passTotal = principal + unlockedReward;
  const remainingOrBurn = effectiveReward - unlockedReward;

  syncMultiplierPresetButtons(principal, rawAssumed);

  const capBadge = $('#sim-cap-badge');
  if (capBadge) capBadge.hidden = !isCapped;
  if (isCapped && !state.wasCapped && !prefersReducedMotion) {
    const lcd = $('#sim-lcd');
    if (lcd) {
      lcd.classList.remove('is-cap-bump');
      void lcd.offsetWidth;
      lcd.classList.add('is-cap-bump');
    }
  }
  state.wasCapped = isCapped;

  const fmt = new Intl.NumberFormat('en-US');
  const burnTag = state.lang === 'zh' ? '（急提销毁）' : ' (Burn)';
  const pendingTag = state.lang === 'zh' ? '（14 天待解锁）' : ' (14D Vesting)';

  setText('#sim-out-pass', `${fmt.format(passTotal)} A9`);
  setText(
    '#sim-out-locked',
    remainingOrBurn > 0 ? `${fmt.format(remainingOrBurn)} A9${isCashout ? burnTag : pendingTag}` : '0 A9',
  );
  setText('#sim-out-fail', `${fmt.format(refundA9)} A9 (-${fmt.format(burnA9)})`);
  setText('#sim-out-cap', `${fmt.format(maxCapReward)} A9`);
}

function renderGasTable() {
  const tbody = $('#gas-tbody');
  if (!tbody) return;
  tbody.innerHTML = GAS_ROWS.map((row) => `
    <tr>
      <td><strong>${state.lang === 'zh' ? row.actionZh : row.actionEn}</strong></td>
      <td class="mono"><span class="gas-pill">${row.fee}</span></td>
      <td>${state.lang === 'zh' ? row.noteZh : row.noteEn}</td>
    </tr>
  `).join('');
}

function renderStages() {
  const container = $('#stages-grid');
  if (!container) return;
  container.innerHTML = I18N[state.lang].stages.map((s) => `
    <li class="stage-item">
      <div class="stage-top">
        <span class="stage-idx">${s.idx}</span>
        <span class="stage-dur mono">${s.dur}</span>
      </div>
      <p>${s.desc}</p>
    </li>
  `).join('');
}

function renderEcosystem() {
  const container = $('#eco-grid');
  if (!container) return;
  container.innerHTML = ECOSYSTEM_PILLARS.map((item) => `
    <article class="eco-card tone-${item.tone}">
      <div class="eco-head">
        <span class="eco-icon">${iconSvg(item.icon, 22)}</span>
        <span class="eco-tag mono">${state.lang === 'zh' ? item.tagZh : item.tagEn}</span>
      </div>
      <h3>${state.lang === 'zh' ? item.titleZh : item.titleEn}</h3>
      <div class="eco-stat mono">${state.lang === 'zh' ? item.statZh : item.statEn}</div>
      <p>${state.lang === 'zh' ? item.descZh : item.descEn}</p>
    </article>
  `).join('');
}

function renderLedger() {
  const tbody = $('#ledger-tbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  SAMPLE_ROUNDS.forEach((round) => {
    const tr = document.createElement('tr');
    if (round.state === 'OBSERVING') tr.className = 'is-live';
    const tag = String(round.id).padStart(2, '0');
    const badgeCls = stateBadgeClass(round.state);
    const statusText = STATE_LABELS[round.state][state.lang];
    tr.innerHTML = `
      <td class="mono"><strong>${tag}</strong></td>
      <td class="mono">${round.multiplier}</td>
      <td class="mono">${formatUsd(round.targetPrice)}</td>
      <td class="mono">${round.qualified} / ${PROTOCOL_SPECS.passTotal}</td>
      <td class="mono">${round.poolA9} A9</td>
      <td><span class="status-badge ${badgeCls}">${statusText}</span></td>
      <td><button type="button" class="pill-btn mono" data-inspect="${round.id}">${t('inspectBtn')}</button></td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll('[data-inspect]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      openRoundModal(Number(btn.getAttribute('data-inspect')), e.currentTarget);
    });
  });
}

/* ==========================================================================
   MODAL (12H Log Details — Accessible Focus Trap & Scrollable)
   ========================================================================== */
function getFocusableElements(container) {
  return Array.from(
    container.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'),
  ).filter((el) => !el.hidden && el.offsetParent !== null);
}

function handleModalKeydown(e) {
  const backdrop = $('#round-modal');
  if (!backdrop || backdrop.hidden) return;
  if (e.key === 'Tab') {
    const focusables = getFocusableElements(backdrop);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
}

function openRoundModal(roundId, triggerEl = null) {
  const round = SAMPLE_ROUNDS.find((r) => r.id === roundId) || SAMPLE_ROUNDS[SAMPLE_ROUNDS.length - 1];
  const backdrop = $('#round-modal');
  const body = $('#modal-body');
  if (!round || !backdrop || !body) return;

  const tag = String(round.id).padStart(2, '0');
  setText('#modal-title', `${t('modalTitlePrefix')}${tag}${t('modalTitleSuffix')}`);

  body.innerHTML = `
    <div class="modal-candle-list">
      ${round.candles.map((c) => {
        const st = c.status === 'hit' ? t('stampLegendHit') : c.status === 'miss' ? t('stampLegendMiss') : t('stampLegendPending');
        const pr = c.price !== null ? formatUsd(c.price) : '—';
        return `
          <div class="modal-candle ${c.status} mono">
            <div class="modal-candle-top"><strong>H${String(c.index).padStart(2, '0')}</strong><span>${st}</span></div>
            <div class="modal-candle-time">${c.hour}</div>
            <div class="modal-candle-price">TWAP ${pr}</div>
          </div>
        `;
      }).join('')}
    </div>
  `;

  clearTimeout(state.modalTimer);
  state.modalTimer = null;
  state.lastModalTrigger = triggerEl || document.activeElement;
  if (state.previousOverflow === null) state.previousOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  backdrop.hidden = false;
  document.addEventListener('keydown', handleModalKeydown);
  requestAnimationFrame(() => backdrop.classList.add('is-open'));
  $('#modal-close')?.focus();
}

function closeRoundModal() {
  const backdrop = $('#round-modal');
  if (!backdrop || backdrop.hidden || state.modalTimer !== null) return;
  backdrop.classList.remove('is-open');
  document.removeEventListener('keydown', handleModalKeydown);
  const finish = () => {
    backdrop.hidden = true;
    document.body.style.overflow = state.previousOverflow ?? '';
    state.previousOverflow = null;
    state.modalTimer = null;
    state.lastModalTrigger?.focus?.();
  };
  if (prefersReducedMotion) finish();
  else state.modalTimer = setTimeout(finish, 180);
}

/* ==========================================================================
   EVENTS & BOOT
   ========================================================================== */
function bindEvents() {
  document.querySelectorAll('[data-sandbox-preset]').forEach((preset) => {
    preset.addEventListener('click', () => {
      const qualified = Number(preset.dataset.sandboxPreset);
      sandboxStamps.forEach((_, index) => { sandboxStamps[index] = index < qualified; });
      renderSandbox(true);
    });
  });

  $('#sandbox-reset')?.addEventListener('click', () => {
    sandboxStamps.fill(false);
    renderSandbox(true);
  });

  $('#theme-toggle')?.addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    applyTheme();
  });

  $('#lang-toggle')?.addEventListener('click', () => {
    state.lang = state.lang === 'zh' ? 'en' : 'zh';
    applyI18n();
  });

  $('#desktop-nav')?.querySelectorAll('a[data-section]').forEach((link) => {
    link.addEventListener('click', () => updateNavActive(link.dataset.section));
  });

  const menuBtn = $('#mobile-menu-btn');
  const drawer = $('#mobile-drawer');
  const closeDrawer = () => {
    if (!drawer || drawer.hidden) return;
    drawer.hidden = true;
    menuBtn?.setAttribute('aria-expanded', 'false');
    if (state.drawerPrevOverflow !== null) {
      document.body.style.overflow = state.drawerPrevOverflow;
      state.drawerPrevOverflow = null;
    }
  };

  menuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!drawer) return;
    const open = drawer.hidden;
    drawer.hidden = !open;
    menuBtn.setAttribute('aria-expanded', String(open));
    if (open) {
      state.drawerPrevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      drawer.querySelector('a')?.focus();
    } else {
      closeDrawer();
    }
  });

  drawer?.querySelectorAll('a').forEach((link) => link.addEventListener('click', closeDrawer));

  document.addEventListener('click', (e) => {
    if (!drawer || drawer.hidden) return;
    if (!drawer.contains(e.target) && !menuBtn?.contains(e.target)) closeDrawer();
  });

  $('#obs-open-modal')?.addEventListener('click', (e) => openRoundModal(state.selectedRoundId, e.currentTarget));
  $('#modal-close')?.addEventListener('click', closeRoundModal);
  $('#round-modal')?.addEventListener('click', (e) => {
    if (e.target === $('#round-modal')) closeRoundModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeDrawer();
      const modal = $('#round-modal');
      if (modal && !modal.hidden) closeRoundModal();
    }
  });

  const stakeInput = $('#sim-stake');
  const assumedInput = $('#sim-assumed-reward');
  if (stakeInput) {
    stakeInput.min = String(PROTOCOL_SPECS.minStakeA9);
    stakeInput.addEventListener('input', updateSimulator);
    stakeInput.addEventListener('blur', () => {
      if (stakeInput.valueAsNumber >= PROTOCOL_SPECS.minStakeA9) return;
      stakeInput.value = String(PROTOCOL_SPECS.minStakeA9);
      updateSimulator();
    });
  }
  if (assumedInput) {
    assumedInput.addEventListener('input', updateSimulator);
    assumedInput.addEventListener('blur', () => {
      const principal = Math.max(PROTOCOL_SPECS.minStakeA9, Number(stakeInput?.value) || PROTOCOL_SPECS.minStakeA9);
      const capped = Math.min(principal * PROTOCOL_SPECS.maxRewardMultiplier, Math.max(0, Math.round(Number(assumedInput.value) || 0)));
      assumedInput.value = String(capped);
      updateSimulator();
    });
  }

  document.querySelectorAll('[data-reward-mult]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mult = Number(btn.dataset.rewardMult) || 1;
      const principal = Math.max(PROTOCOL_SPECS.minStakeA9, Number(stakeInput?.value) || PROTOCOL_SPECS.minStakeA9);
      if (assumedInput) assumedInput.value = String(Math.round(principal * mult));
      updateSimulator();
    });
  });

  const tierGroup = $('#sim-tier-group');
  if (tierGroup) {
    const tierBtns = Array.from(tierGroup.querySelectorAll('[data-tier]'));
    const selectTier = (btn) => {
      tierBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-checked', String(active));
      });
      state.simUnlockTier = btn.dataset.tier || '0.2';
      updateSimulator();
    };
    tierBtns.forEach((btn, idx) => {
      btn.addEventListener('click', () => selectTier(btn));
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          const next = tierBtns[(idx + 1) % tierBtns.length];
          selectTier(next);
          next.focus();
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          const prev = tierBtns[(idx - 1 + tierBtns.length) % tierBtns.length];
          selectTier(prev);
          prev.focus();
        }
      });
    });
  }

  $('#sim-weight-group')?.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('#sim-weight-group')?.querySelectorAll('.seg-btn').forEach((b) => {
        b.classList.remove('is-active');
        b.setAttribute('aria-pressed', 'false');
      });
      btn.classList.add('is-active');
      btn.setAttribute('aria-pressed', 'true');
      state.simRefundRatio = Number(btn.dataset.weight) || 0.95;
      updateSimulator();
    });
  });

  $('#back-to-top')?.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion ? 'auto' : 'smooth' });
  });
}

// 初始化巨型奖池与链上销毁计数（null 不伪造为 0）
for (const [id, amount] of [
  ['pool-giant-num', PROTOCOL_SPECS.rewardPoolA9],
  ['burn-counter', CHAIN_TELEMETRY.confirmedBurned],
  ['remain-counter', CHAIN_TELEMETRY.remainingSupply],
]) {
  if (amount === null) continue;
  const counter = document.getElementById(id);
  if (!counter) continue;
  counter.dataset.countTarget = String(amount);
  counter.textContent = `${amount.toLocaleString('en-US')}${counter.dataset.countSuffix || ''}`;
}

bindEvents();

const miniAppHref = `${location.protocol === 'file:' ? 'https:' : location.protocol}//app.a9.lat/`;
document.querySelectorAll('[data-miniapp-cta]').forEach((el) => {
  el.setAttribute('href', miniAppHref);
  el.setAttribute('target', '_blank');
  el.setAttribute('rel', 'noopener noreferrer');
});

// Hydrate official community & legal links from a9.json single source of truth
const footerNav = document.querySelector('.footer-nav');
if (footerNav && !footerNav.dataset.officialLinksMounted) {
  footerNav.dataset.officialLinksMounted = '1';
  const appendLink = (href, label, i18nKey = null) => {
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    if (i18nKey) a.setAttribute('data-i18n', i18nKey);
    a.textContent = label;
    footerNav.appendChild(a);
  };
  appendLink(`${miniAppHref}terms.html`, t('footerTerms'), 'footerTerms');
  appendLink(`${miniAppHref}privacy.html`, t('footerPrivacy'), 'footerPrivacy');
  fetch('./a9.json')
    .then((r) => (r.ok ? r.json() : null))
    .then((meta) => {
      if (!meta || !Array.isArray(meta.social)) return;
      meta.social.forEach((url) => {
        if (typeof url !== 'string') return;
        const label = url.includes('t.me/') ? 'Telegram' : url.includes('x.com/') ? 'X (@A9_Ton)' : 'Community';
        appendLink(url, label);
      });
    })
    .catch(() => {});
}

applyI18n();
setupDataAwakening();
setupScrollSpy();

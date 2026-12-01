import {
  PROTOCOL_SPECS,
  CHAIN_TELEMETRY,
  SAMPLE_ROUNDS,
  STATE_LABELS,
  ECOSYSTEM_PILLARS,
  GAS_ROWS,
  I18N,
  readPrincipal,
} from './data.js';

const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const SVG_NS = 'http://www.w3.org/2000/svg';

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
  lang: document.documentElement.lang === 'en' ? 'en' : 'zh',
  theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  selectedRoundId: 3,
  selectedCandleIdx: null,
  simRefundRatio: 0.95,
  simUnlockTier: '0',
  simSelectedMult: 3, // keeps assumed reward synced when user edits principal
  wasCapped: false,
  lastSandboxOutcome: 'pass',
  activeNavSection: 'observatory',
  lastModalTrigger: null,
  modalTimer: null,
};

const sandboxStamps = Array.from(
  { length: PROTOCOL_SPECS.passTotal },
  (_, index) => index < PROTOCOL_SPECS.passRequired,
);

const $ = (sel) => document.querySelector(sel);

function syncScrollLock() {
  const overlayOpen = $('#round-modal:not([hidden]), #mobile-drawer:not([hidden])');
  document.documentElement.classList.toggle('is-scroll-locked', Boolean(overlayOpen));
}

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
  state.activeNavSection = sectionId;
  nav.querySelectorAll('a[data-section]').forEach((link) => {
    link.classList.toggle('is-active', link.dataset.section === sectionId);
  });
}

function setupScrollSpy() {
  const sections = ['observatory', 'unlock', 'allocation', 'ecosystem']
    .map((id) => document.getElementById(id))
    .filter(Boolean);
  if (!('IntersectionObserver' in window) || sections.length === 0) return;

  const spy = new IntersectionObserver((entries) => {
    const visible = entries
      .filter((e) => e.isIntersecting)
      .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
    if (visible.length > 0) updateNavActive(visible[0].target.id);
  }, { rootMargin: '-22% 0px -56% 0px', threshold: [0.1, 0.35] });

  sections.forEach((sec) => spy.observe(sec));
}

/* ==========================================================================
   THEME & I18N
   ========================================================================== */
function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  officialPreferences.write('theme', state.theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', state.theme === 'dark' ? '#121318' : '#F4F5F8');
  const toggleBtn = $('#theme-toggle');
  if (toggleBtn) toggleBtn.setAttribute('aria-pressed', String(state.theme === 'dark'));
  setText('#theme-label', state.theme === 'dark' ? t('themeToLight') : t('themeToDark'));
}

function applyI18n() {
  document.documentElement.lang = state.lang === 'zh' ? 'zh-CN' : 'en';
  document.title = t('pageTitle');
  officialPreferences.write('lang', state.lang);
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
  renderGasMatrix();
  renderEcosystem();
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
  if (barEl) barEl.setAttribute('width', String(pct));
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

function selectObservatoryCandle(round, candle) {
  state.selectedCandleIdx = candle.index;
  const stampGrid = $('#stamp-grid');
  if (stampGrid) {
    stampGrid.querySelectorAll('button[data-slot]').forEach((tile) => {
      const active = Number(tile.dataset.slot) === candle.index;
      tile.classList.toggle('is-active', active);
      tile.setAttribute('aria-pressed', String(active));
    });
  }
  const chartWrap = $('#obs-twap-chart');
  if (chartWrap) {
    chartWrap.querySelectorAll('[data-bar-slot]').forEach((bar) => {
      bar.classList.toggle('is-active', Number(bar.dataset.barSlot) === candle.index);
    });
  }
  const statusTxt = candle.status === 'hit'
    ? t('stampLegendHit')
    : candle.status === 'miss'
      ? t('stampLegendMiss')
      : t('stampLegendPending');
  const priceTxt = candle.price !== null ? formatUsd(candle.price) : '—';
  let deltaTxt = '';
  if (candle.price !== null && round.targetPrice) {
    const pct = ((candle.price - round.targetPrice) / round.targetPrice) * 100;
    deltaTxt = ` (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)`;
  }
  setText('#stamp-inspector', `H${String(candle.index).padStart(2, '0')} (${candle.hour}) · TWAP ${priceTxt}${deltaTxt} · ${statusTxt}`);
}

function renderTwapChart(round) {
  const wrap = $('#obs-twap-chart');
  if (!wrap) return;
  setText('#chart-target-tag', `${t('chartTargetTag')} ${formatUsd(round.targetPrice)}`);

  const prices = round.candles.map((c) => c.price).filter((p) => p !== null);
  const minVal = Math.min(round.targetPrice * 0.88, ...prices);
  const maxVal = Math.max(round.targetPrice * 1.12, ...prices);
  const span = Math.max(0.0001, maxVal - minVal);

  const W = 320;
  const H = 96;
  const padTop = 10;
  const padBottom = 18;
  const plotH = H - padTop - padBottom;
  const barGap = 5;
  const barW = (W - barGap * 11) / 12;

  const yOf = (val) => padTop + plotH - ((val - minVal) / span) * plotH;
  const targetY = yOf(round.targetPrice);

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'twap-svg');
  svg.setAttribute('role', 'group');
  svg.setAttribute('aria-label', t('chartTitle'));

  round.candles.forEach((c, i) => {
    const x = i * (barW + barGap);
    const valY = c.price !== null ? yOf(c.price) : padTop + plotH * 0.62;
    const h = Math.max(8, padTop + plotH - valY);

    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', x.toFixed(1));
    rect.setAttribute('y', valY.toFixed(1));
    rect.setAttribute('width', barW.toFixed(1));
    rect.setAttribute('height', h.toFixed(1));
    rect.setAttribute('rx', '4');
    rect.setAttribute('tabindex', '0');
    rect.setAttribute('role', 'button');
    rect.setAttribute('aria-label', `H${String(c.index).padStart(2, '0')} TWAP ${c.price !== null ? formatUsd(c.price) : '—'}`);
    rect.setAttribute('data-bar-slot', String(c.index));
    rect.setAttribute('class', `twap-bar ${c.status}${state.selectedCandleIdx === c.index ? ' is-active' : ''}`);
    rect.addEventListener('click', () => selectObservatoryCandle(round, c));
    rect.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectObservatoryCandle(round, c);
      }
    });
    svg.appendChild(rect);

    if (i === 0 || i === 7 || i === 11) {
      const label = document.createElementNS(SVG_NS, 'text');
      label.setAttribute('x', (x + barW / 2).toFixed(1));
      label.setAttribute('y', String(H - 3));
      label.setAttribute('text-anchor', 'middle');
      label.setAttribute('class', 'twap-axis-label');
      label.textContent = `H${String(c.index).padStart(2, '0')}`;
      svg.appendChild(label);
    }
  });

  const targetLine = document.createElementNS(SVG_NS, 'line');
  targetLine.setAttribute('x1', '0');
  targetLine.setAttribute('x2', String(W));
  targetLine.setAttribute('y1', targetY.toFixed(1));
  targetLine.setAttribute('y2', targetY.toFixed(1));
  targetLine.setAttribute('class', 'twap-target-line');
  svg.appendChild(targetLine);

  wrap.replaceChildren(svg);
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
  setText('#obs-pool', `${round.poolA9} A9`);

  renderTwapChart(round);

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
    btn.addEventListener('click', () => selectObservatoryCandle(round, c));
    stampGrid.appendChild(btn);
  });

  if (state.selectedCandleIdx === null) {
    setText('#stamp-inspector', t('stampHint'));
  } else {
    const activeCandle = round.candles.find((c) => c.index === state.selectedCandleIdx);
    if (activeCandle) selectObservatoryCandle(round, activeCandle);
  }
}

function renderSandbox(animateTransition = true) {
  const grid = $('#sandbox-stamps');
  if (!grid) return;
  if (!grid.childElementCount) {
    sandboxStamps.forEach((_, index) => {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.tabIndex = index === 0 ? 0 : -1;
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
  const outcome = qualified === 0 ? 'empty' : qualified >= PROTOCOL_SPECS.passRequired ? 'pass' : 'fail';
  setText('#sandbox-count', `${qualified} / ${PROTOCOL_SPECS.passTotal}`);
  setText('#sandbox-verdict', t(outcome === 'empty' ? 'sandboxEmpty' : outcome === 'pass' ? 'sandboxPass' : 'sandboxFail'));

  const resEl = $('#sandbox-result');
  if (resEl) {
    resEl.dataset.outcome = outcome;
    if (animateTransition && !prefersReducedMotion && outcome !== state.lastSandboxOutcome) {
      resEl.classList.remove('is-transitioning');
      void resEl.offsetWidth;
      resEl.classList.add('is-transitioning');
    }
  }
  state.lastSandboxOutcome = outcome;

  const resetBtn = $('#sandbox-reset');
  if (resetBtn) {
    if (qualified === 0 && document.activeElement === resetBtn) grid.firstElementChild?.focus();
    resetBtn.disabled = qualified === 0;
  }
}

function bindSandboxNavigation() {
  const grid = $('#sandbox-stamps');
  if (!grid) return;

  grid.addEventListener('focusin', (event) => {
    if (event.target.parentElement !== grid) return;
    grid.querySelector('[tabindex="0"]')?.setAttribute('tabindex', '-1');
    event.target.tabIndex = 0;
  });

  grid.addEventListener('keydown', (event) => {
    const tiles = Array.from(grid.children);
    const index = tiles.indexOf(event.target);
    if (index < 0) return;

    const columns = Number(getComputedStyle(grid).getPropertyValue('--flag-columns')) || 6;
    const rowStart = index - index % columns;
    const rowEnd = Math.min(rowStart + columns - 1, tiles.length - 1);
    const destinations = {
      ArrowLeft: Math.max(rowStart, index - 1),
      ArrowRight: Math.min(rowEnd, index + 1),
      ArrowUp: index - columns,
      ArrowDown: index + columns,
      Home: event.ctrlKey ? 0 : rowStart,
      End: event.ctrlKey ? tiles.length - 1 : rowEnd,
    };
    const next = destinations[event.key];
    if (typeof next !== 'number') return;
    event.preventDefault();
    tiles[next]?.focus();
  });
}

/* ==========================================================================
   14D INTERACTIVE UNLOCK CURVE (SVG synced with Simulator Tier)
   ========================================================================== */
const unlockCheckpoints = [0, 7, 10, PROTOCOL_SPECS.linearVestingDays];

function selectUnlockTier(tier) {
  const { immediateUnlockPct, instantCashoutPct, linearVestingDays } = PROTOCOL_SPECS;
  const isCashout = tier === 'cashout';
  const day = isCashout ? 0 : Number(tier);
  const remainingPct = 100 - immediateUnlockPct;
  const denominator = isCashout ? 10_000 : 100 * linearVestingDays;
  const numerator = isCashout
    ? immediateUnlockPct * 100 + remainingPct * instantCashoutPct
    : immediateUnlockPct * linearVestingDays + remainingPct * day;
  return { day, isCashout, numerator, denominator, pct: numerator * 100 / denominator };
}

function applyUnlockTier(tier) {
  state.simUnlockTier = tier;
  $('#sim-tier-group')?.querySelectorAll('[data-tier]').forEach((button) => {
    const active = button.dataset.tier === tier;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-checked', String(active));
    button.tabIndex = active ? 0 : -1;
  });
  updateSimulator();
}

function renderUnlockCurve() {
  const wrap = $('#unlock-curve-wrap');
  if (!wrap) return;

  const { day: activeDay, pct: activePct, isCashout } = selectUnlockTier(state.simUnlockTier);
  const pctLabel = Number(activePct.toFixed(2));

  const pillLabel = isCashout
    ? (state.lang === 'zh' ? '第 0 天 · 急提 44%（烧 56%）' : 'Day 0 · 44% Fast (56% Burn)')
    : (state.lang === 'zh' ? `第 ${activeDay} 天 · 已解锁 ${pctLabel}%` : `Day ${activeDay} · ${pctLabel}% Vested`);
  setText('#curve-active-pill', pillLabel);

  const W = 420;
  const H = 176;
  const padL = 38;
  const padR = 16;
  const padT = 16;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xOf = (d) => padL + (d / PROTOCOL_SPECS.linearVestingDays) * plotW;
  const yOf = (p) => padT + plotH - (p / 100) * plotH;

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'curve-svg');
  svg.setAttribute('role', 'group');
  svg.setAttribute('aria-label', t('curveCardTitle'));

  const addEl = (tag, attrs, text = null, parent = svg) => {
    const el = document.createElementNS(SVG_NS, tag);
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, String(v)));
    if (text !== null) el.textContent = text;
    parent.appendChild(el);
    return el;
  };

  // Horizontal grid lines (0%, 20%, 60%, 100%)
  [0, 20, 60, 100].forEach((p) => {
    const y = yOf(p);
    addEl('line', { x1: padL, x2: W - padR, y1: y.toFixed(1), y2: y.toFixed(1), class: 'curve-grid-line' });
    addEl('text', { x: padL - 6, y: (y + 3).toFixed(1), 'text-anchor': 'end', class: 'curve-axis-text' }, `${p}%`);
  });

  // X-axis labels
  unlockCheckpoints.forEach((d) => {
    addEl('text', { x: xOf(d).toFixed(1), y: H - 6, 'text-anchor': 'middle', class: 'curve-axis-text' }, `D${d}`);
  });

  if (isCashout) {
    // Day 0 Instant 20% (green) + 24% cashout (gold) + 56% burn (red)
    addEl('rect', {
      x: padL, y: yOf(20).toFixed(1), width: plotW, height: (yOf(0) - yOf(20)).toFixed(1),
      class: 'curve-area-vested',
    });
    addEl('rect', {
      x: padL, y: yOf(44).toFixed(1), width: plotW, height: (yOf(20) - yOf(44)).toFixed(1),
      class: 'curve-area-cashout',
    });
    addEl('rect', {
      x: padL, y: yOf(100).toFixed(1), width: plotW, height: (yOf(44) - yOf(100)).toFixed(1),
      class: 'curve-area-burn',
    });
  } else {
    // Pending area under full 14D curve
    const fullPoly = [
      `${xOf(0).toFixed(1)},${yOf(0).toFixed(1)}`,
      `${xOf(0).toFixed(1)},${yOf(20).toFixed(1)}`,
      `${xOf(14).toFixed(1)},${yOf(100).toFixed(1)}`,
      `${xOf(14).toFixed(1)},${yOf(0).toFixed(1)}`,
    ].join(' ');
    addEl('polygon', { points: fullPoly, class: 'curve-area-pending' });

    // Vested area up to activeDay
    if (activeDay > 0) {
      const vestedPoly = [
        `${xOf(0).toFixed(1)},${yOf(0).toFixed(1)}`,
        `${xOf(0).toFixed(1)},${yOf(20).toFixed(1)}`,
        `${xOf(activeDay).toFixed(1)},${yOf(activePct).toFixed(1)}`,
        `${xOf(activeDay).toFixed(1)},${yOf(0).toFixed(1)}`,
      ].join(' ');
      addEl('polygon', { points: vestedPoly, class: 'curve-area-vested' });
    } else {
      addEl('rect', {
        x: padL, y: yOf(20).toFixed(1), width: 12, height: (yOf(0) - yOf(20)).toFixed(1),
        class: 'curve-area-vested',
      });
    }
  }

  // Main 14D linear unlock curve
  addEl('path', {
    d: `M ${xOf(0).toFixed(1)} ${yOf(0).toFixed(1)} L ${xOf(0).toFixed(1)} ${yOf(20).toFixed(1)} L ${xOf(14).toFixed(1)} ${yOf(100).toFixed(1)}`,
    class: 'curve-line',
  });

  // Active checkpoint marker
  const mx = xOf(activeDay);
  const my = yOf(activePct);
  addEl('line', {
    x1: mx.toFixed(1), x2: mx.toFixed(1), y1: padT, y2: yOf(0).toFixed(1),
    class: 'curve-marker-line',
  });

  // Interactive checkpoint nodes (bi-directionally synced with simulator tier radiogroup)
  unlockCheckpoints.forEach((day) => {
    const tier = String(day);
    const { pct } = selectUnlockTier(tier);
    const cx = xOf(day).toFixed(1);
    const cy = yOf(pct).toFixed(1);
    const isCurrent = state.simUnlockTier === tier;
    const label = Number(pct.toFixed(2));
    const node = addEl('g', {
      tabindex: '0',
      role: 'button',
      'aria-label': state.lang === 'zh' ? `第 ${day} 天 · ${label}%` : `Day ${day} · ${label}%`,
      'aria-pressed': String(isCurrent),
      'data-curve-tier': tier,
      class: `curve-node${isCurrent ? ' is-active' : ''}`,
    });
    addEl('circle', { cx, cy, r: 16, fill: 'transparent', 'aria-hidden': 'true' }, null, node);
    addEl('circle', { cx, cy, r: isCurrent ? 6 : 4.5, class: 'curve-node-dot', 'aria-hidden': 'true' }, null, node);
    node.addEventListener('click', () => applyUnlockTier(tier));
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        applyUnlockTier(tier);
      }
    });
  });

  if (isCashout) {
    addEl('circle', { cx: mx.toFixed(1), cy: my.toFixed(1), r: '6', class: 'curve-dot' });
  }

  const focusedTier = document.activeElement?.dataset.curveTier;
  wrap.replaceChildren(svg);
  if (focusedTier) svg.querySelector(`[data-curve-tier="${focusedTier}"]`)?.focus({ preventScroll: true });
}

/* ==========================================================================
   SIMULATOR — Presets + Validation + Synced Multiplier + 5x Cap Damping
   ========================================================================== */
function syncPrincipalPresetButtons(principal) {
  document.querySelectorAll('[data-stake-preset]').forEach((btn) => {
    const val = Number(btn.dataset.stakePreset);
    const active = principal === val;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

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
  const errRow = $('#sim-stake-error');
  if (!stakeInput) return;

  renderUnlockCurve();

  const principal = readPrincipal(stakeInput);
  const validPrincipal = principal !== null;

  stakeInput.setAttribute('aria-invalid', String(!validPrincipal));
  if (errRow) errRow.hidden = validPrincipal;

  if (!validPrincipal) {
    syncPrincipalPresetButtons(-1);
    syncMultiplierPresetButtons(-1, -1);
    const capBadge = $('#sim-cap-badge');
    if (capBadge) capBadge.hidden = true;
    setText('#sim-out-pass', '—');
    setText('#sim-out-locked', '—');
    setText('#sim-out-fail', '—');
    setText('#sim-out-cap', '—');
    return;
  }

  syncPrincipalPresetButtons(principal);

  const { isCashout, numerator, denominator } = selectUnlockTier(state.simUnlockTier);

  const allowedRatios = new Set([0.95, 0.90, 0.85]);
  const refundRatio = allowedRatios.has(state.simRefundRatio) ? state.simRefundRatio : 0.95;
  const refundA9 = Math.floor(principal * refundRatio);
  const burnA9 = principal - refundA9;

  const maxCapReward = principal * PROTOCOL_SPECS.maxRewardMultiplier;
  const rawAssumed = Math.max(0, Math.floor(Number(assumedInput?.value) || 0));
  const isCapped = rawAssumed > maxCapReward;
  const effectiveReward = Math.min(maxCapReward, rawAssumed);
  const unlockedReward = Math.floor(effectiveReward * numerator / denominator);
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

function renderGasMatrix() {
  const grid = $('#gas-grid');
  if (!grid) return;
  grid.innerHTML = GAS_ROWS.map((row) => `
    <li class="gas-item">
      <strong>${state.lang === 'zh' ? row.actionZh : row.actionEn}</strong>
      <span class="gas-pill mono">${row.fee}</span>
      <p>${state.lang === 'zh' ? row.noteZh : row.noteEn}</p>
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
  backdrop.hidden = false;
  syncScrollLock();
  document.addEventListener('keydown', handleModalKeydown);
  requestAnimationFrame(() => {
    if (!backdrop.hidden && state.modalTimer === null) backdrop.classList.add('is-open');
  });
  $('#modal-close')?.focus();
}

function closeRoundModal() {
  const backdrop = $('#round-modal');
  if (!backdrop || backdrop.hidden || state.modalTimer !== null) return;
  backdrop.classList.remove('is-open');
  document.removeEventListener('keydown', handleModalKeydown);
  const finish = () => {
    backdrop.hidden = true;
    syncScrollLock();
    state.modalTimer = null;
    state.lastModalTrigger?.focus?.({ preventScroll: true });
  };
  if (prefersReducedMotion) finish();
  else state.modalTimer = setTimeout(finish, 180);
}

/* ==========================================================================
   EVENTS & BOOT
   ========================================================================== */
function bindEvents() {
  bindSandboxNavigation();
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
    const restoreFocus = drawer.contains(document.activeElement);
    drawer.hidden = true;
    menuBtn?.setAttribute('aria-expanded', 'false');
    syncScrollLock();
    if (restoreFocus) menuBtn?.focus({ preventScroll: true });
  };

  menuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!drawer) return;
    if (!drawer.hidden) {
      closeDrawer();
      return;
    }
    drawer.hidden = false;
    menuBtn.setAttribute('aria-expanded', 'true');
    syncScrollLock();
    drawer.querySelector('a')?.focus();
  });

  drawer?.querySelectorAll('a').forEach((link) => link.addEventListener('click', closeDrawer));
  window.matchMedia('(max-width: 980px)').addEventListener('change', (event) => {
    if (!event.matches) closeDrawer();
  });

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

  const applyPrincipalValue = (val) => {
    if (!stakeInput) return;
    stakeInput.value = String(val);
    if (state.simSelectedMult && assumedInput) {
      assumedInput.value = String(Math.round(val * state.simSelectedMult));
    }
    updateSimulator();
  };

  if (stakeInput) {
    stakeInput.min = String(PROTOCOL_SPECS.minStakeA9);
    stakeInput.addEventListener('input', () => {
      const n = readPrincipal(stakeInput);
      if (state.simSelectedMult && assumedInput && n !== null) {
        assumedInput.value = String(Math.round(n * state.simSelectedMult));
      }
      updateSimulator();
    });
  }

  document.querySelectorAll('[data-stake-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = Number(btn.dataset.stakePreset) || 10000;
      applyPrincipalValue(val);
    });
  });

  $('#sim-stake-reset')?.addEventListener('click', () => applyPrincipalValue(10000));

  if (assumedInput) {
    assumedInput.addEventListener('input', () => {
      state.simSelectedMult = null;
      updateSimulator();
    });
    assumedInput.addEventListener('blur', () => {
      const principal = readPrincipal(stakeInput);
      if (principal === null) return;
      const capped = Math.min(principal * PROTOCOL_SPECS.maxRewardMultiplier, Math.max(0, Math.round(Number(assumedInput.value) || 0)));
      assumedInput.value = String(capped);
      updateSimulator();
    });
  }

  document.querySelectorAll('[data-reward-mult]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mult = Number(btn.dataset.rewardMult) || 1;
      state.simSelectedMult = mult;
      const principal = readPrincipal(stakeInput);
      if (assumedInput && principal !== null) assumedInput.value = String(Math.round(principal * mult));
      updateSimulator();
    });
  });

  const tierGroup = $('#sim-tier-group');
  if (tierGroup) {
    const tierBtns = Array.from(tierGroup.querySelectorAll('[data-tier]'));
    tierBtns.forEach((btn, idx) => {
      btn.addEventListener('click', () => applyUnlockTier(btn.dataset.tier));
      btn.addEventListener('keydown', (e) => {
        const last = tierBtns.length - 1;
        const positions = {
          ArrowRight: idx === last ? 0 : idx + 1,
          ArrowDown: idx === last ? 0 : idx + 1,
          ArrowLeft: idx === 0 ? last : idx - 1,
          ArrowUp: idx === 0 ? last : idx - 1,
          Home: 0,
          End: last,
        };
        const next = tierBtns[positions[e.key]];
        if (!next) return;
        e.preventDefault();
        applyUnlockTier(next.dataset.tier);
        next.focus();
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

// 初始化巨型奖池与链上销毁计数（null 严禁伪造为 0，保持主网待同步空状态）
const poolCounter = document.getElementById('pool-giant-num');
if (poolCounter) {
  poolCounter.dataset.countTarget = String(PROTOCOL_SPECS.rewardPoolA9);
  poolCounter.textContent = `${PROTOCOL_SPECS.rewardPoolA9.toLocaleString('en-US')}${poolCounter.dataset.countSuffix || ''}`;
}
for (const [id, amount] of [
  ['burn-counter', CHAIN_TELEMETRY.confirmedBurned],
  ['remain-counter', CHAIN_TELEMETRY.remainingSupply],
]) {
  if (amount === null) continue;
  const counter = document.getElementById(id);
  if (!counter) continue;
  counter.classList.remove('is-pending');
  counter.removeAttribute('data-i18n');
  counter.dataset.countTarget = String(amount);
  counter.textContent = `${amount.toLocaleString('en-US')}${counter.dataset.countSuffix || ''}`;
}

bindEvents();

const miniAppHref = 'https://app.a9.lat/';
const miniAppEntry = new URL(miniAppHref);
const referralCode = new URLSearchParams(window.location.search).get('ref') || '';
if (/^[A-Za-z0-9]{6}$/.test(referralCode)) miniAppEntry.searchParams.set('ref', referralCode.toUpperCase());
document.querySelectorAll('[data-miniapp-cta]').forEach((el) => {
  el.setAttribute('href', miniAppEntry.href);
  el.setAttribute('target', '_blank');
  el.setAttribute('rel', 'noopener noreferrer');
});

// Hydrate official community & legal links from a9.json with resilient fallback
const footerNav = document.querySelector('.footer-nav');
if (footerNav && !footerNav.dataset.officialLinksMounted) {
  footerNav.dataset.officialLinksMounted = '1';
  const mountedHrefs = new Set();
  const appendLink = (href, label, i18nKey = null) => {
    if (mountedHrefs.has(href)) return;
    mountedHrefs.add(href);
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

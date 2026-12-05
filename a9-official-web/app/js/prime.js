/**
 * Production first-screen prime.
 * - promotes the full stylesheets without blocking first paint
 * - starts the real read-only data contract before the app module graph
 * - renders only business fields already present in the stage 0/1 definition
 * - hands the same snapshot to data.js so config/rounds are fetched once
 * - never writes storage, opens a wallet, or creates a second router
 */
(function () {
  const shell = document.getElementById('a9-prime');
  const cfg = window.__A9_CONFIG__ || {};
  const params = new URLSearchParams(location.search);
  const isDemo = cfg.lockMode === true ? false : (params.get('mode') || cfg.mode || 'demo') !== 'live';

  for (const link of document.querySelectorAll('link[data-a9-css]')) {
    if (link.rel === 'stylesheet') continue;
    link.addEventListener('load', () => link.setAttribute('data-a9-css-loaded', '1'), { once: true });
    link.rel = 'stylesheet';
  }

  function primeData() {
    if (isDemo) {
      return import('./demo-data.js').then(m => ({ kind: 'demo', snapshot: m.demoFixture('early') }));
    }
    return import('./data.js').then(m => m.loadPrimeLiveSnapshot());
  }

  // data.js consumes this promise once; no duplicate config/rounds request.
  const pending = primeData();
  window.__A9_PRIME_SNAPSHOT__ = pending;

  if (!shell) return;

  const el = name => shell.querySelector(`[data-prime-${name}]`);
  const pad = n => String(Math.max(0, Math.floor(n))).padStart(2, '0');
  const clock = s => `${pad(s / 3600)}:${pad((s % 3600) / 60)}:${pad(s % 60)}`;

  let timer = null;
  let ctaHandler = null;
  let done = false;

  const cleanup = () => {
    if (done) return;
    done = true;
    if (timer) clearInterval(timer);
    if (ctaHandler) document.getElementById('a9-prime-cta')?.removeEventListener('click', ctaHandler);
    window.removeEventListener('a9:app-ready', cleanup);
  };
  window.addEventListener('a9:app-ready', cleanup, { once: true });

  function showError(error) {
    window.__A9_PRIME_ERROR__ = error?.message || 'PRIME_FAILED';
    shell.classList.remove('p-hero');
    shell.classList.add('p-error');
    shell.setAttribute('role', 'alert');
    shell.replaceChildren();
    const title = document.createElement('strong');
    title.textContent = isDemo ? '演示数据暂不可用' : '实时数据暂不可用';
    const note = document.createElement('p');
    note.textContent = isDemo ? '未能读取演示夹具，不显示替代余额。' : '未能读取轮次配置，不显示替代余额或模拟数据。';
    const retry = document.createElement('button');
    retry.className = 'p-cta';
    retry.type = 'button';
    retry.textContent = '重试';
    retry.addEventListener('click', () => location.reload(), { once: true });
    shell.append(title, note, retry);
  }

  Promise.all([pending, import('./data.js'), import('./round-state.js'), import('./i18n.js'), import('./quest/quest-ui.js')]).then(([result, data, roundState, language, questUi]) => {
    if (done) return;
    const d = result.kind === 'demo' ? result.snapshot : null;
    const detail = d?.detail || null;
    const rounds = result.kind === 'live' ? result.rounds : (d?.rounds || []);
    const round = detail || data.pickFocusRound(rounds);
    if (!round) throw new Error('NO_ROUND');
    const roundId = Number(round.roundId || 0);
    if (!roundId) throw new Error('MISSING_FIELD');

    const L = language.L;
    const paintPhase = () => {
      const state = roundState.deriveRoundUiState({ detail: { ...round, protocolConfig: result.config || d?.config }, serverNowMs: data.serverNowMs() });
      const remaining = state.earlyCountdownMs ?? state.countdownMs;
      el('phase').textContent = state.badgeLabel;
      el('countdown').textContent = remaining === null ? state.countdownLabel : clock(remaining / 1000);
      el('timer-label').textContent = state.earlyCountdownMs !== null ? L('距头矿结束', 'First 6H ends in') : state.title;
    };
    el('round').textContent = L(`第 ${pad(roundId)} 关`, `Stage ${pad(roundId)}`);
    el('mode').textContent = isDemo ? L('演示', 'Demo') : (cfg.network === 'testnet' ? L('测试网 · 只读', 'Testnet · Read-only') : L('只读', 'Read-only'));
    paintPhase();
    el('pool').textContent = data.formatRoundA9(round.rewardBudgetRaw);
    const targetRaw = round.targetPriceUsdE8;
    el('target').textContent = round.targetLocked === false || targetRaw === null || targetRaw === undefined || targetRaw === ''
      ? '—' : questUi.fmtUsdOrDash(Number(targetRaw) / 1e8);
    el('note').textContent = isDemo
      ? L('演示数据。完整应用将在首屏后接管。', 'Demo data. The app is loading.')
      : L('只读验收模式：仅连接钱包与查询，不执行资金动作。', 'Read-only mode: wallet connection and queries only.');
    const cta = document.getElementById('a9-prime-cta');
    cta.textContent = isDemo ? L('一键插卡锁仓冲关', 'Select cards to enter') : L('一键连接钱包开始', 'Connect wallet');
    cta.disabled = false;
    shell.setAttribute('aria-busy', 'false');
    window.__A9_PRIME_FIELDS_AT__ = performance.now();
    // Warm the four canonical route handlers in parallel with app boot. The
    // router module is shared with app.js, so this is a cache warm, not a
    // second route system or a duplicate data fetch.
    Promise.resolve().then(() => import('./router.js')).then(({ matchRoute, loadRouteHandler }) => {
      for (const routePath of ['/round', '/rewards', '/market', '/team']) {
        const route = matchRoute(routePath).route;
        if (route && route.path) loadRouteHandler(route).catch(() => {});
      }
    }).catch(() => {});
    ctaHandler = () => {
      window.__A9_PRIME_CTA__ = true;
      if (!isDemo) window.dispatchEvent(new Event('a9:wallet-intent'));
      cta.textContent = L('正在打开…', 'Opening…');
    };
    cta.addEventListener('click', ctaHandler, { once: true });
    timer = setInterval(paintPhase, 1000);
  }).catch(e => { if (!done) showError(e); });
})();

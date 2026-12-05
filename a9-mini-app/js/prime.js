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

  async function readJson(path) {
    const res = await fetch(path, { credentials: 'include', cache: 'no-store' });
    let body;
    try { body = await res.json(); } catch { throw new Error('BAD_RESPONSE'); }
    if (!body || !body.ok) throw new Error(body?.error?.code || 'API_ERROR');
    return body.data;
  }

  function primeData() {
    if (isDemo) {
      return import('./demo-data.js').then(m => ({ kind: 'demo', snapshot: m.demoFixture('early') }));
    }
    return Promise.all([readJson('/api/config'), readJson('/api/rounds')])
      .then(([config, rounds]) => ({ kind: 'live', config, rounds }));
  }

  // data.js consumes this promise once; no duplicate config/rounds request.
  const pending = primeData();
  window.__A9_PRIME_SNAPSHOT__ = pending;

  if (!shell) return;

  const el = name => shell.querySelector(`[data-prime-${name}]`);
  const pad = n => String(Math.max(0, Math.floor(n))).padStart(2, '0');
  const clock = s => `${pad(s / 3600)}:${pad((s % 3600) / 60)}:${pad(s % 60)}`;
  const fmtA9 = raw => {
    try { return (BigInt(raw) / 1000000000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
    catch { return '—'; }
  };
  const usd = e8 => Number.isFinite(Number(e8)) ? '$' + (Number(e8) / 1e8).toFixed(6) : '—';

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

  pending.then(result => {
    if (done) return;
    const d = result.kind === 'demo' ? result.snapshot : null;
    const detail = d?.detail || null;
    const rounds = result.kind === 'live' ? result.rounds : (d?.rounds || []);
    const round = detail || rounds.find(r => r && (r.state === 'STAKING_OPEN' || r.roundId)) || null;
    if (!round) throw new Error('NO_ROUND');
    const roundId = Number(round.roundId || 0);
    if (!roundId || !round.rewardBudgetRaw || !round.targetPriceUsdE8) throw new Error('MISSING_FIELD');

    let seconds = Number(round.earlySecondsRemaining ?? round.secondsRemaining ?? 0);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      const close = Number(round.earlyCloseAt || round.stakeCloseAt || 0);
      seconds = close > 0 ? Math.max(0, Math.floor((close - Date.now()) / 1000)) : 0;
    }
    el('round').textContent = `第 ${pad(roundId)} 关`;
    el('phase').textContent = round.inFirst6h ? '头矿 6 小时' : (round.state === 'OBSERVING' ? '冲价 12 小时' : '锁仓中');
    el('mode').textContent = isDemo ? '演示' : (cfg.network === 'testnet' ? '测试网 · 只读' : '只读');
    el('countdown').textContent = clock(seconds);
    el('timer-label').textContent = '距头矿结束';
    el('pool').textContent = `${fmtA9(round.rewardBudgetRaw)} A9`;
    el('target').textContent = usd(round.targetPriceUsdE8);
    el('note').textContent = isDemo
      ? '演示数据。完整应用将在首屏后接管。'
      : '只读验收模式：仅连接钱包与查询，不执行资金动作。';
    const cta = document.getElementById('a9-prime-cta');
    cta.textContent = isDemo ? '一键插卡锁仓冲关' : '一键连接钱包开始';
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
      cta.textContent = '正在打开…';
    };
    cta.addEventListener('click', ctaHandler, { once: true });
    timer = setInterval(() => {
      if (seconds > 0) seconds -= 1;
      el('countdown').textContent = clock(seconds);
      if (seconds <= 0) clearInterval(timer);
    }, 1000);
  }).catch(e => { if (!done) showError(e); });
})();

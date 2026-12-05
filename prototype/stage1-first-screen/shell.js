/* Stage 1 first-screen prototype controller.
   No storage writes, no wallet SDK, no fund action. It only renders the
   server-provided first screen and hands control to the real app. */
(() => {
  const hero = document.getElementById('proto-hero');
  const error = document.getElementById('proto-error');
  const state = {
    variant: hero?.dataset.variant || 'D',
    hydrating: false,
    hydrated: false,
    appReady: false,
    cssLoaded: false,
    cssError: false,
    appError: false,
    hydrateStart: null,
    hydratedAt: null,
    pendingCta: false,
    pendingWallet: false,
    domReadyAt: performance.now(),
  };
  window.__proto = state;

  if (!hero) {
    const retry = document.getElementById('proto-retry');
    if (retry) retry.addEventListener('click', () => location.reload(), { once: true });
    return;
  }

  const pad = n => String(Math.max(0, Math.floor(n))).padStart(2, '0');
  const format = s => `${pad(s / 3600)}:${pad((s % 3600) / 60)}:${pad(s % 60)}`;
  let left = Number(hero.dataset.countdown || 0);
  const timer = hero.querySelector('[data-proto-countdown]');
  const paint = () => { if (timer) timer.textContent = format(left); };
  paint();
  const tick = setInterval(() => {
    if (left > 0) { left -= 1; paint(); }
    if (left <= 0) clearInterval(tick);
  }, 1000);

  const tabs = [...document.querySelectorAll('[data-proto-tab]')];
  const cta = document.getElementById('proto-cta');
  const wallet = document.getElementById('btn-wallet-pill');
  const cssHrefs = (hero.dataset.css || '').split(',').map(s => s.trim()).filter(Boolean);

  const loadCss = () => Promise.all(cssHrefs.map(href => new Promise(resolve => {
    if (document.querySelector(`link[data-proto-css="${href}"]`)) return resolve();
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.protoCss = href;
    link.addEventListener('load', resolve, { once: true });
    link.addEventListener('error', () => { state.cssError = true; resolve(); }, { once: true });
    document.head.appendChild(link);
  }))).then(() => { state.cssLoaded = true; });

  const finish = () => {
    if (state.hydrated || !state.appReady || !state.cssLoaded) return;
    state.hydrated = true;
    state.hydratedAt = performance.now();
    clearInterval(tick);
    document.documentElement.dataset.protoHydrated = '1';
    performance.mark('proto:hydrated');
    for (const tab of tabs) tab.removeEventListener('click', onTab);
    cta?.removeEventListener('click', onCta);
    wallet?.removeEventListener('click', onWallet);
    requestAnimationFrame(() => {
      if (state.pendingCta) {
        const real = document.querySelector('#q-open-stake, #q-stage-connect');
        if (real && !real.disabled) { real.click(); performance.mark('proto:cta-action'); }
        else state.ctaError = true;
      }
      if (state.pendingWallet) {
        const realWallet = document.getElementById('btn-wallet-pill');
        if (realWallet && !realWallet.disabled) { realWallet.click(); performance.mark('proto:wallet-action'); }
        else state.walletError = true;
      }
      window.dispatchEvent(new Event('proto:hydrated'));
    });
  };

  requestAnimationFrame(() => {
    const visible = el => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const c = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden';
    };
    const hit = el => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return !!at && (at === el || el.contains(at));
    };
    const tabsOk = tabs.every(t => visible(t) && hit(t));
    const ctaOk = !!cta && visible(cta) && !cta.disabled && hit(cta);
    const text = (hero.innerText || '').replace(/\s+/g, ' ');
    state.firstScreenAt = performance.now();
    const fieldsOk = (text.includes('奖池预算') && text.includes('目标价') && text.includes('头矿 6 小时') && /第\s*\d{2}\s*关/.test(text)) || (text.includes('Pool budget') && text.includes('Target price') && text.includes('Head-mine') && /Stage\s*\d{2}/.test(text));
    state.firstScreenReady = tabsOk && ctaOk && fieldsOk && /\d{2}:\d{2}:\d{2}/.test(text) && !document.getElementById('proto-error');
    performance.mark('proto:first-screen');
  });

  const hydrate = reason => {
    if (state.hydrating || state.hydrated) return;
    state.hydrating = true;
    state.hydrateStart = performance.now();
    state.reason = reason;
    performance.mark('proto:hydrate-start');
    void loadCss().then(finish);
    const app = document.createElement('script');
    app.type = 'module';
    app.src = hero.dataset.app;
    app.dataset.protoApp = '1';
    app.addEventListener('error', () => { state.appError = true; }, { once: true });
    document.body.appendChild(app);
    if (hero.dataset.webEntry === '1') {
      const web = document.createElement('script');
      web.type = 'module';
      web.async = true;
      web.src = '/app/js/web-entry.js';
      web.dataset.protoWebEntry = '1';
      document.body.appendChild(web);
    }
  };

  function onTab() { hydrate('tab'); }
  function onCta(event) {
    event.preventDefault();
    state.pendingCta = true;
    hydrate('cta');
  }
  function onWallet(event) {
    event.preventDefault();
    state.pendingWallet = true;
    hydrate('wallet');
  }

  window.addEventListener('a9:app-ready', () => { state.appReady = true; finish(); }, { once: true });

  for (const tab of tabs) tab.addEventListener('click', onTab);
  cta?.addEventListener('click', onCta);
  wallet?.addEventListener('click', onWallet);

  if (state.variant === 'C') {
    window.addEventListener('load', () => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(() => hydrate('idle'), { timeout: 1500 });
      else setTimeout(() => hydrate('idle'), 600);
    }, { once: true });
  } else if (state.variant === 'D') {
    requestAnimationFrame(() => requestAnimationFrame(() => hydrate('paint')));
  }
  // B hydrates only on the first tab/CTA/wallet interaction.
})();

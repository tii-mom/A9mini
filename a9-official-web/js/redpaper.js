const root = document.documentElement;

function applyPreferences() {
  document.title = root.lang === 'en' ? 'A9 Redpaper · Price-Unlock Rules' : 'A9 红皮书 · 涨价解锁规则与链上验真';
  const dark = root.dataset.theme === 'dark';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#121318' : '#F4F5F8';
  const themeBtn = document.querySelector('#paper-theme');
  if (themeBtn) themeBtn.setAttribute('aria-pressed', String(dark));
}

document.querySelector('#paper-language')?.addEventListener('click', () => {
  root.lang = root.lang === 'en' ? 'zh-CN' : 'en';
  try {
    localStorage.setItem('a9_official_lang', root.lang === 'en' ? 'en' : 'zh');
  } catch {}
  applyPreferences();
});

document.querySelector('#paper-theme')?.addEventListener('click', () => {
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem('a9_official_theme', root.dataset.theme);
  } catch {}
  applyPreferences();
});

applyPreferences();

const principalInput = document.querySelector('#paper-principal');
const amountFormatter = new Intl.NumberFormat('en-US');

function updateScenarios() {
  if (!principalInput) return;
  const principal = principalInput.valueAsNumber;
  const valid = Number.isSafeInteger(principal)
    && principal >= Number(principalInput.min)
    && principal <= Number(principalInput.max);
  principalInput.setAttribute('aria-invalid', String(!valid));
  const errEl = document.querySelector('#paper-input-error');
  if (errEl) errEl.hidden = valid;

  const capReward = principal * 5;
  const earlyRefund = Math.floor(principal * 0.95);
  const lateBurn = principal - Math.floor(principal * 0.90);
  const earlyExitRefund = Math.floor(principal * 0.85);
  // Day 0 30% Instant Cashout on 5x cap reward: 20% instant + 80% * 30% = 44%
  const cashoutCap = Math.floor(capReward * 0.44);

  for (const [id, value] of [
    ['paper-reward-cap', capReward],
    ['paper-refund', earlyRefund],
    ['paper-burn', lateBurn],
    ['paper-early-exit', earlyExitRefund],
    ['paper-cashout', cashoutCap],
  ]) {
    const el = document.getElementById(id);
    if (el) el.textContent = valid ? `${amountFormatter.format(value)} A9` : '—';
  }
}

principalInput?.addEventListener('input', updateScenarios);
updateScenarios();

const miniAppHref = `${location.protocol === 'file:' ? 'https:' : location.protocol}//app.a9.lat/`;
document.querySelectorAll('[data-miniapp-cta]').forEach((el) => {
  el.setAttribute('href', miniAppHref);
  el.setAttribute('target', '_blank');
  el.setAttribute('rel', 'noopener noreferrer');
});

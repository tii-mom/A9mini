import { readPrincipal } from './data.js';
import { referralUrl } from './referral-links.js';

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
  officialPreferences.write('lang', root.lang === 'en' ? 'en' : 'zh');
  applyPreferences();
});

document.querySelector('#paper-theme')?.addEventListener('click', () => {
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  officialPreferences.write('theme', root.dataset.theme);
  applyPreferences();
});

applyPreferences();

// Scroll-Spy for Redpaper TOC
const toc = document.querySelector('#paper-toc');
const tocLinks = Array.from(toc?.querySelectorAll('a[data-chapter]') ?? []);
const chapters = tocLinks
  .map((a) => document.getElementById(a.dataset.chapter))
  .filter(Boolean);

function setActiveChapter(id) {
  const active = tocLinks.find((link) => link.dataset.chapter === id);
  if (!active || active.getAttribute('aria-current') === 'location') return;
  tocLinks.forEach((link) => {
    link.classList.toggle('is-active', link === active);
    if (link === active) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  });

  const bounds = toc.getBoundingClientRect();
  const item = active.getBoundingClientRect();
  if (item.right > bounds.right) toc.scrollLeft += item.right - bounds.right + 4;
  if (item.left < bounds.left) toc.scrollLeft += item.left - bounds.left - 4;
}

tocLinks.forEach((a) => {
  a.addEventListener('click', () => setActiveChapter(a.dataset.chapter));
});

if (chapters.length > 0) {
  let frame = 0;
  const updateChapter = () => {
    frame = 0;
    const scroller = document.scrollingElement;
    const atBottom = scroller.scrollTop > 0
      && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2;
    const marker = Math.max(window.innerHeight * 0.26, toc.getBoundingClientRect().bottom + 20);
    const passed = chapters.filter((chapter) => chapter.getBoundingClientRect().top <= marker);
    const active = atBottom ? chapters.at(-1) : (passed.at(-1) ?? chapters[0]);
    setActiveChapter(active.id);
  };
  const scheduleUpdate = () => {
    if (!frame) frame = requestAnimationFrame(updateChapter);
  };
  window.addEventListener('scroll', scheduleUpdate, { passive: true });
  window.addEventListener('resize', scheduleUpdate);
  scheduleUpdate();
}

// Principal Scenario Calculator with Presets & Validation
const principalInput = document.querySelector('#paper-principal');
const amountFormatter = new Intl.NumberFormat('en-US');

function syncPresets(val) {
  document.querySelectorAll('[data-paper-preset]').forEach((btn) => {
    const active = Number(btn.dataset.paperPreset) === val;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function updateScenarios() {
  if (!principalInput) return;
  const principal = readPrincipal(principalInput);
  const valid = principal !== null;
  principalInput.setAttribute('aria-invalid', String(!valid));
  const errEl = document.querySelector('#paper-input-error');
  if (errEl) errEl.hidden = valid;
  syncPresets(valid ? principal : -1);

  const capReward = principal * 5;
  const earlyRefund = Math.floor(principal * 0.95);
  const lateBurn = principal - Math.floor(principal * 0.90);
  const earlyExitRefund = Math.floor(principal * 0.85);
  // Day 0 Early Withdrawal on 5x cap reward: 20% instant + 80% * 30% = 44%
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
document.querySelectorAll('[data-paper-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (!principalInput) return;
    principalInput.value = btn.dataset.paperPreset;
    updateScenarios();
  });
});
document.querySelector('#paper-input-reset')?.addEventListener('click', () => {
  if (!principalInput) return;
  principalInput.value = '1000';
  updateScenarios();
});
updateScenarios();

const miniAppHref = referralUrl('https://app.a9.lat/');
document.querySelectorAll('[data-miniapp-cta]').forEach((el) => {
  el.setAttribute('href', miniAppHref);
  el.setAttribute('target', '_blank');
  el.setAttribute('rel', 'noopener noreferrer');
});

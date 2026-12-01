import { isTelegramEnvironment } from './tma.js';
import { store } from './store.js';
import { L } from './i18n.js';

document.documentElement.dataset.surface = isTelegramEnvironment() ? 'telegram' : 'browser';
if (window.__A9_CONFIG__?.fixture === true) {
  const notice = document.createElement('p');
  notice.className = 'web-fixture-notice';
  notice.textContent = '本地测试数据 / Local fixtures';
  document.body.prepend(notice);
}
if (document.documentElement.dataset.entry === 'official') {
  const links = document.createElement('nav');
  links.className = 'web-document-links';
  const paintLinks = () => {
    const ref = new URLSearchParams(window.location.search).get('ref') || '';
    const query = /^[A-Za-z0-9]{6}$/.test(ref) ? `?ref=${ref.toUpperCase()}` : '';
    links.setAttribute('aria-label', L('规则与帮助', 'Rules and help'));
    links.innerHTML = `<a href="#/rules">${L('规则与帮助', 'Rules and help')}</a><a href="/redpaper/${query}">${L('了解 A9', 'About A9')}</a>`;
  };
  paintLinks();
  store.subscribe(paintLinks);
  document.getElementById('app-main')?.before(links);
}

const userAgent = navigator.userAgent || '';
if (/MicroMessenger|MQQBrowser|\bQQ\//i.test(userAgent)) {
  const guide = document.getElementById('in-app-browser-guide');
  guide.hidden = false;
  document.querySelector('.tma-shell')?.setAttribute('inert', '');
}

if (isTelegramEnvironment() && !window.Telegram?.WebApp) {
  const script = document.createElement('script');
  script.src = 'https://telegram.org/js/telegram-web-app.js';
  script.async = true;
  const finish = () => {
    window.__A9_TELEGRAM_SCRIPT_DONE__ = true;
    window.dispatchEvent(new Event('a9:telegram-ready'));
  };
  script.addEventListener('load', finish, { once: true });
  script.addEventListener('error', finish, { once: true });
  document.head.append(script);
}

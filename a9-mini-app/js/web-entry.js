import { isTelegramEnvironment } from './tma.js';
import { store } from './store.js';
import { L } from './i18n.js';
import { icon } from './icons.js';

document.documentElement.dataset.surface = isTelegramEnvironment() ? 'telegram' : 'browser';
if (window.__A9_CONFIG__?.fixture === true) {
  const notice = document.createElement('p');
  notice.className = 'web-fixture-notice';
  notice.textContent = '本地测试数据 / Local fixtures';
  document.body.prepend(notice);
}
let documentLinks = null;
if (document.documentElement.dataset.entry === 'official') {
  documentLinks = document.createElement('nav');
  documentLinks.className = 'web-document-links';
  let linksSignature = '';
  const paintLinks = () => {
    const ref = new URLSearchParams(window.location.search).get('ref') || '';
    const query = /^[A-Za-z0-9]{6}$/.test(ref) ? `?ref=${ref.toUpperCase()}` : '';
    const signature = `${L('规则与帮助', 'Rules and help')}|${query}`;
    if (signature === linksSignature) return;
    linksSignature = signature;
    documentLinks.setAttribute('aria-label', L('规则与帮助', 'Rules and help'));
    documentLinks.innerHTML = `<a class="web-redpaper-link" href="/redpaper/${query}">${icon('book', 18)}<span>${L('红皮书', 'Redpaper')}</span></a><a class="web-rules-link" href="#/rules">${icon('info', 16)}<span>${L('规则与帮助', 'Rules and help')}</span></a>`;
  };
  paintLinks();
  store.subscribe(paintLinks);
}

if (document.documentElement.dataset.surface === 'browser') {
  const tabbar = document.getElementById('app-tabbar');
  const main = document.getElementById('app-main');
  if (tabbar && main) {
    // Keep one navigation node and its history/active state at both breakpoints.
    const mobileAnchor = document.createComment('mobile navigation');
    tabbar.before(mobileAnchor);
    const navColumn = document.createElement('aside');
    navColumn.className = 'web-nav-column';
    navColumn.id = 'web-nav-column';
    main.before(navColumn);
    const desktop = window.matchMedia('(min-width: 960px)');
    const attachMobileLinks = () => {
      if (!documentLinks || desktop.matches || documentLinks.isConnected) return;
      main.after(documentLinks);
    };
    const placeNavigation = () => {
      if (desktop.matches) {
        navColumn.append(tabbar);
        if (documentLinks) navColumn.append(documentLinks);
      } else {
        mobileAnchor.after(tabbar);
        // The footer links sit after a container that grows from skeleton to
        // real content. Inserting them before that growth moves a visible
        // 130 px block out of the viewport and creates a 0.12 CLS entry.
        // Attach after the app has rendered its final first-screen height.
        if (window.__A9_APP_READY_TS) attachMobileLinks();
      }
    };
    placeNavigation();
    desktop.addEventListener('change', placeNavigation);
    window.addEventListener('a9:app-ready', attachMobileLinks, { once: true });
    setTimeout(attachMobileLinks, 3000);
  }
} else if (documentLinks) {
  document.getElementById('app-main')?.after(documentLinks);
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

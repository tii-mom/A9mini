import { isTelegramEnvironment } from './tma.js';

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

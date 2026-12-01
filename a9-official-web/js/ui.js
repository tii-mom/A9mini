// 轻量 UI 原语：状态块、区块标题、表格、弹层、Toast。
// 只生成 DOM 结构，不绑定业务逻辑；交互统一由 app.js 的事件委托处理。
import { escapeHtml } from './format.js';
import { t } from './i18n.js';
import { messageFor } from './api.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function badge(text, tone = 'neutral') {
  return `<span class="a9-badge is-${escapeHtml(tone)}">${escapeHtml(text)}</span>`;
}

export function stateBlock(kind, { title = null, message = '', action = null } = {}) {
  const head = title ? `<strong>${escapeHtml(title)}</strong>` : '';
  const button = action
    ? `<button type="button" class="a9-btn a9-btn-ghost" data-action="${escapeHtml(action.name)}">${escapeHtml(action.label)}</button>`
    : '';
  return `<div class="a9-state is-${escapeHtml(kind)}" role="${kind === 'error' ? 'alert' : 'status'}">
    ${head}<p>${escapeHtml(message)}</p>${button}
  </div>`;
}

export function loadingBlock(message = null) {
  return `<div class="a9-state is-loading" role="status" aria-live="polite">
    <span class="a9-spinner" aria-hidden="true"></span><p>${escapeHtml(message || t('loading'))}</p>
  </div>`;
}

export function emptyBlock(message = null) {
  return stateBlock('empty', { message: message || t('empty') });
}

export function errorBlock(message, retryAction = 'retry') {
  return stateBlock('error', { message, action: { name: retryAction, label: t('retry') } });
}

/** 错误一律按 code 本地化，不直接展示底层英文文案。 */
export function errorText(err, lang) {
  if (!err) return messageFor('API_ERROR', lang);
  return messageFor(err, lang);
}

export function sectionHead(title, sub = null, aside = null) {
  return `<header class="a9-sec-head">
    <div><h2>${escapeHtml(title)}</h2>${sub ? `<p>${escapeHtml(sub)}</p>` : ''}</div>
    ${aside ? `<div class="a9-sec-aside">${aside}</div>` : ''}
  </header>`;
}

export function card(inner, { className = '', label = null } = {}) {
  const aria = label ? ` aria-label="${escapeHtml(label)}"` : '';
  return `<section class="a9-card ${className}"${aria}>${inner}</section>`;
}

export function kv(label, value, { mono = true, tone = null } = {}) {
  return `<div class="a9-kv"><dt>${escapeHtml(label)}</dt><dd class="${mono ? 'mono' : ''}${tone ? ` is-${tone}` : ''}">${value}</dd></div>`;
}

export function table(headers, rows, { empty = null, className = '', hideOnMobile = [] } = {}) {
  if (!rows.length) return empty || emptyBlock();
  const hidden = new Set(hideOnMobile);
  const cls = (index) => (hidden.has(index) ? ' class="a9-hide-sm"' : '');
  return `<div class="a9-table-wrap"><table class="a9-table ${className}">
    <thead><tr>${headers.map((h, i) => `<th scope="col"${cls(i)}>${escapeHtml(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((cells) => `<tr>${cells.map((c, i) => `<td${cls(i)}>${c}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
}

export function staleBadge(fetchedAt, lang) {
  if (!fetchedAt) return '';
  const time = new Date(fetchedAt).toLocaleTimeString(lang === 'en' ? 'en-GB' : 'zh-CN', { hour12: false });
  return `<span class="a9-stale mono" title="${escapeHtml(t('updatedAt'))}">${escapeHtml(t('updatedAt'))} ${time}</span>`;
}

let toastTimer = null;
export function toast(message, tone = 'info') {
  let host = $('#a9-toast');
  if (!host) {
    host = document.createElement('div');
    host.id = 'a9-toast';
    host.className = 'a9-toast-host';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    document.body.appendChild(host);
  }
  host.innerHTML = `<div class="a9-toast is-${escapeHtml(tone)}">${escapeHtml(message)}</div>`;
  host.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { host.hidden = true; host.innerHTML = ''; }, 4200);
}

let lastFocused = null;
export function openModal(title, bodyHtml) {
  const host = $('#a9-modal');
  if (!host) return;
  lastFocused = document.activeElement;
  host.innerHTML = `<div class="a9-modal-backdrop" data-action="close-modal"></div>
    <div class="a9-modal-sheet" role="dialog" aria-modal="true" aria-labelledby="a9-modal-title">
      <header class="a9-modal-head">
        <h3 id="a9-modal-title">${escapeHtml(title)}</h3>
        <button type="button" class="a9-btn a9-btn-ghost" data-action="close-modal" aria-label="${escapeHtml(t('close'))}">${escapeHtml(t('close'))}</button>
      </header>
      <div class="a9-modal-body" tabindex="0">${bodyHtml}</div>
    </div>`;
  host.hidden = false;
  const focusTarget = host.querySelector('.a9-modal-body');
  focusTarget?.focus();
}

export function closeModal() {
  const host = $('#a9-modal');
  if (!host || host.hidden) return;
  host.hidden = true;
  host.innerHTML = '';
  if (lastFocused && typeof lastFocused.focus === 'function') lastFocused.focus();
  lastFocused = null;
}

export function isModalOpen() {
  const host = $('#a9-modal');
  return Boolean(host && !host.hidden);
}

/** Tab 语义控件：左右方向键切换，Home/End 跳转。 */
export function bindTablist(root, selector, onSelect) {
  const tabs = $$(selector, root);
  tabs.forEach((tab, index) => {
    tab.addEventListener('keydown', (event) => {
      let next = null;
      if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
      if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = tabs.length - 1;
      if (next === null) return;
      event.preventDefault();
      tabs[next].focus();
      onSelect(tabs[next]);
    });
  });
}

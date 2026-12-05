/**
 * A9 纯正任天堂第一方几何舞台装饰与多色矢量功能图标库
 * - 纯正任天堂 Switch 级几何网格与清晰平涂矢量图标
 */

/**
 * 方案 A：定制任天堂第一方多色粗描边矢量功能图标（2.5px 描边 + 纯色平涂，零锯齿、自适应亮暗主题）
 * @param {'market'|'trophy'|'vault'|'rules'|'tower'|'guild'|'ticket'} name
 * @param {number} size
 */
export function renderNintendoGateIcon(name, size = 34) {
  const icons = {
    market: `
      <rect x="6" y="13" width="28" height="20" rx="5" fill="#F0AE14" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.4"/>
      <path d="M5 13C5 9.5 7.5 7 11 7H29C32.5 7 35 9.5 35 13V16H5V13Z" fill="#E60012" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.4"/>
      <rect x="17" y="7" width="6" height="26" fill="#FFFFFF" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.2"/>
      <circle cx="20" cy="19" r="3.5" fill="#E60012" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2"/>`,
    trophy: `
      <path d="M11 8H29V16C29 21 25 24.5 20 24.5C15 24.5 11 21 11 16V8Z" fill="#F0AE14" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.4" stroke-linejoin="round"/>
      <path d="M11 11H7C6.5 15.5 8.5 18 11.5 18.5" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.4" stroke-linecap="round"/>
      <path d="M29 11H33C33.5 15.5 31.5 18 28.5 18.5" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.4" stroke-linecap="round"/>
      <path d="M17 24.5H23V29H17V24.5Z" fill="#E60012" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.2"/>
      <rect x="12" y="29" width="16" height="4.5" rx="2" fill="#FFFFFF" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.4"/>
      <path d="M20 11.5L21.3 14.3L24.3 14.7L22.1 16.8L22.7 19.7L20 18.3L17.3 19.7L17.9 16.8L15.7 14.7L18.7 14.3L20 11.5Z" fill="#FFFFFF"/>`,
    vault: `
      <rect x="6" y="8" width="28" height="25" rx="6" fill="#2574E8" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.4"/>
      <rect x="10" y="12" width="20" height="17" rx="3.5" fill="#FFFFFF" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2"/>
      <circle cx="20" cy="20.5" r="5" fill="#F0AE14" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.2"/>
      <circle cx="20" cy="20.5" r="1.8" fill="#171920"/>
      <path d="M20 15.5V17M20 24V25.5M15 20.5H16.5M23.5 20.5H25" stroke="var(--nt-svg-stroke, #171920)" stroke-width="1.8" stroke-linecap="round"/>`,
    rules: `
      <rect x="8" y="6" width="24" height="28" rx="5" fill="#12A85D" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.4"/>
      <rect x="12" y="10" width="16" height="10" rx="2.5" fill="#FFFFFF" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2"/>
      <path d="M15.5 15L18.5 17.5L24.5 12.5" stroke="#12A85D" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M13 24.5H27M13 28.5H22" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round"/>`,
    tower: `
      <path d="M11 16L20 6L29 16H11Z" fill="#E60012" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.4" stroke-linejoin="round"/>
      <rect x="12" y="16" width="16" height="17" rx="3" fill="#FFFFFF" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.4"/>
      <circle cx="20" cy="23.5" r="4.8" fill="#F0AE14" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.2"/>
      <path d="M20 21V23.8L22 25" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2" stroke-linecap="round"/>`,
    guild: `
      <path d="M20 6L32 10.5V20.5C32 27.5 26.8 32 20 34.5C13.2 32 8 27.5 8 20.5V10.5L20 6Z" fill="#2574E8" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.4" stroke-linejoin="round"/>
      <path d="M20 12L22.2 16.8L27.5 17.4L23.5 20.9L24.6 26L20 23.4L15.4 26L16.5 20.9L12.5 17.4L17.8 16.8L20 12Z" fill="#F0AE14" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2" stroke-linejoin="round"/>`,
    ticket: `
      <rect x="6" y="10" width="28" height="20" rx="5" fill="#E60012" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2.4"/>
      <circle cx="6" cy="20" r="3" fill="#F4F5F8" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2"/>
      <circle cx="34" cy="20" r="3" fill="#F4F5F8" stroke="var(--nt-svg-stroke, #171920)" stroke-width="2"/>
      <path d="M20 14.5L21.5 17.8L25 18.2L22.3 20.6L23 24L20 22.2L17 24L17.7 20.6L15 18.2L18.5 17.8L20 14.5Z" fill="#F0AE14" stroke="var(--nt-svg-stroke, #171920)" stroke-width="1.6" stroke-linejoin="round"/>`,
  };
  const body = icons[name] || icons.tower;
  return `<svg class="nt-gate-svg" width="${size}" height="${size}" viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${body}</svg>`;
}

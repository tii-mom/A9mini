// 数字与时间格式化：全站完整展示，不缩写（禁止「7 亿」「700M」这类写法）。
const A9_DECIMALS = 9n;
const SCALE = 10n ** A9_DECIMALS;

function group(intStr) {
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** raw(9 位小数) -> 带千分位的 A9 字符串，最多保留 maxFrac 位小数并去掉尾随零。 */
export function formatA9Raw(raw, { maxFrac = 4 } = {}) {
  if (raw === null || raw === undefined || raw === '') return null;
  let value;
  try { value = BigInt(String(raw)); } catch { return null; }
  const negative = value < 0n;
  if (negative) value = -value;
  const whole = value / SCALE;
  const frac = value % SCALE;
  let fracStr = frac.toString().padStart(9, '0');
  if (maxFrac < 9) fracStr = fracStr.slice(0, Math.max(0, maxFrac));
  fracStr = fracStr.replace(/0+$/, '');
  return `${negative ? '-' : ''}${group(whole.toString())}${fracStr ? `.${fracStr}` : ''}`;
}

/** 带单位与空值语义：null 表示「暂无数据」，绝不写成 0。 */
export function formatA9(raw, { suffix = true, maxFrac = 4, empty = '—' } = {}) {
  const text = formatA9Raw(raw, { maxFrac });
  if (text === null) return empty;
  return suffix ? `${text} A9` : text;
}

/** nano GRAM(9 位) -> GRAM。 */
export function formatGram(nano, { empty = '—', maxFrac = 3 } = {}) {
  const text = formatA9Raw(nano, { maxFrac });
  return text === null ? empty : `${text} GRAM`;
}

/** USD e8 价格：保持 6 位有效小数，不做科学计数法。 */
export function formatUsdE8(raw, { empty = '—' } = {}) {
  if (raw === null || raw === undefined || raw === '') return empty;
  let value;
  try { value = BigInt(String(raw)); } catch { return empty; }
  if (value <= 0n) return empty;
  const whole = value / 100_000_000n;
  const frac = (value % 100_000_000n).toString().padStart(8, '0').replace(/0+$/, '');
  return `$${group(whole.toString())}${frac ? `.${frac.slice(0, 6)}` : ''}`;
}

/** 百分比（bps）。 */
export function formatBps(bps, { empty = '—' } = {}) {
  const n = Number(bps);
  if (!Number.isFinite(n)) return empty;
  return `${(n / 100).toFixed(n % 100 === 0 ? 0 : 2)}%`;
}

export function formatCount(value, { empty = '—' } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return empty;
  return group(String(Math.trunc(n)));
}

/** 倒计时：始终由服务端秒数驱动，本地只做递减。 */
export function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.trunc(Number(totalSeconds) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (v) => String(v).padStart(2, '0');
  if (d > 0) return `${d}D ${pad(h)}:${pad(m)}:${pad(sec)}`;
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

/** 同步时间：使用页面语言，秒级足够。 */
export function formatTime(ms, lang = 'zh') {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const date = new Date(n);
  return date.toLocaleString(lang === 'en' ? 'en-GB' : 'zh-CN', {
    hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

export function shortAddress(address, { head = 6, tail = 6 } = {}) {
  const value = String(address || '');
  if (value.length <= head + tail + 3) return value || '—';
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

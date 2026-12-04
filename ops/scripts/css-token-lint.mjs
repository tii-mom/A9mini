#!/usr/bin/env node
/**
 * A9 CSS 设计 token 守卫
 *
 * 目的：阻止设计系统继续漂移。实测基线（Stage A 前）：
 *   font-size 76 种 / token 化 9.2%、border-radius 46 种、box-shadow 148 种、
 *   line-height 18 种 / 0%、cubic-bezier 18 种、过渡时长 20 种、
 *   z-index 22 个散值（含 999 / 10000）、禁用透明度 5 种。
 *
 * 用法：
 *   node ops/scripts/css-token-lint.mjs              # 对照基线，超出则退出码 1
 *   node ops/scripts/css-token-lint.mjs --report     # 只打印现状，不判失败
 *   node ops/scripts/css-token-lint.mjs --write-baseline  # 把当前计数写为基线
 *   node ops/scripts/css-token-lint.mjs --json       # 机器可读输出
 *
 * 设计取舍：
 *   - 只扫描 a9-mini-app/css/*.css（官网 app/css 是 sync-app 产物，官网独有样式独立维护）
 *   - 允许 10px 字号（--fs-2xs 的极小标注档），但禁止 <10px 与任何半像素字号
 *   - 小 z-index（0–10）视为层内堆叠，不判违规；>= 40 必须是 token 允许值
 *   - 圆角/阴影允许存量，但新增裸值会被计数推高，从而在对照基线时暴露
 */

import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CSS_DIR = join(ROOT, 'a9-mini-app', 'css');
const BASELINE_PATH = join(ROOT, 'ops', 'scripts', 'css-token-baseline.json');

const args = new Set(process.argv.slice(2));
const REPORT_ONLY = args.has('--report');
const WRITE_BASELINE = args.has('--write-baseline');
const AS_JSON = args.has('--json');

/** 设计系统允许的字号档位（px）。0 表示用 var() 引用 token，天然合规。
 *  28–40 为 Hero 大数字专用档（流体展示，刻意取值）；其余为正文/标注档。 */
const ALLOWED_FONT_SIZES = new Set([10, 11, 12, 13, 14, 15, 16, 17, 18, 20, 22, 24, 28, 30, 32, 36, 40]);
/** 圆角允许值（px 或关键字）。50% 用于正圆，999 为胶囊，inherit 为继承。
 *  12px/16px 是 components.css 既有契约档位（visual-and-mall-5f.test.mjs 锁定）。 */
const ALLOWED_RADII = new Set(['0', '0px', '3px', '6px', '10px', '12px', '14px', '16px', '20px', '24px', '999px', '50%', 'inherit']);
/** 过渡/动画时长允许值（ms）。 */
const ALLOWED_DURATIONS = new Set([90, 140, 200, 320, 520]);
/** z-index 允许的层级值（token 层）与层内小值。 */
const ALLOWED_Z_INDEX = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 40, 80, 120, 160]);

const files = readdirSync(CSS_DIR).filter((f) => f.endsWith('.css')).sort();

/** @type {{id:string, desc:string, hits:Array<{file:string,line:number,value:string,snippet:string}>}[]} */
const rules = [];
function addRule(id, desc) {
  const r = { id, desc, hits: [] };
  rules.push(r);
  return r;
}

const halfPxFont = addRule('font-size-halfpx', '半像素字号会导致文字渲染发虚');
const tinyFont = addRule('font-size-under-10px', '字号小于 10px，移动端可读性不足');
const oddFont = addRule('font-size-offscale', '字号不在设计系统档位内');
const bareRadius = addRule('radius-offscale', '圆角不在设计系统档位内');
const bareDuration = addRule('duration-offscale', '过渡时长不在 5 档之内（交互响应必须统一）');
const magicZ = addRule('z-index-magic', 'z-index 使用魔法值（应使用 --z-* token）');
const magicZHigh = addRule('z-index-over-token', 'z-index ≥ 40 但不在 token 层级内');

const sources = files.map((name) => {
  const text = readFileSync(join(CSS_DIR, name), 'utf8');
  return { name, text, lines: text.split('\n') };
});

function lineOf(text, index) {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}
function snippetAt(text, index) {
  const start = text.lastIndexOf('\n', index) + 1;
  const end = text.indexOf('\n', index);
  return text.slice(start, end === -1 ? undefined : end).trim().slice(0, 160);
}
function push(rule, src, index, value) {
  rule.hits.push({ file: src.name, line: lineOf(src.text, index), value, snippet: snippetAt(src.text, index) });
}

for (const src of sources) {
  const { text } = src;

  // ---- font-size ----
  for (const m of text.matchAll(/font-size:\s*([0-9]*\.?[0-9]+)px/g)) {
    const raw = m[1];
    const val = parseFloat(raw);
    const idx = m.index + m[0].indexOf('font-size');
    if (raw.includes('.')) { push(halfPxFont, src, idx, raw + 'px'); continue; }
    if (val < 10) { push(tinyFont, src, idx, raw + 'px'); continue; }
    if (!ALLOWED_FONT_SIZES.has(val)) push(oddFont, src, idx, raw + 'px');
  }

  // ---- border-radius（只看单值；多值简写单独处理）----
  for (const m of text.matchAll(/border-radius:\s*([^;{}]+)/g)) {
    let value = m[1].trim().replace(/!important/, '').trim();
    if (value.includes('var(')) continue;
    const idx = m.index;
    // 四角简写：拆成单值，全部命中允许集合才算合规
    const parts = value.split(/\s+/).filter(Boolean);
    const bad = parts.some((p) => !ALLOWED_RADII.has(p));
    // 斜杠语法（椭圆圆角）不计入，避免误伤
    if (bad && !value.includes('/')) push(bareRadius, src, idx, value.slice(0, 60));
  }

  // ---- transition 时长：交互响应必须统一到 5 档 ----
  for (const m of text.matchAll(/transition(?:-duration)?:\s*([^;{}]+)/g)) {
    const value = m[1];
    if (value.includes('var(')) continue;
    for (const d of value.matchAll(/([0-9]*\.?[0-9]+)(ms|s)\b/g)) {
      const ms = d[2] === 's' ? parseFloat(d[1]) * 1000 : parseFloat(d[1]);
      if (ms < 1) continue; // 0s / 0.001ms：立即完成与 visibility 即时切换，属技术必需
      if (!ALLOWED_DURATIONS.has(ms)) {
        push(bareDuration, src, m.index, `${d[1]}${d[2]}`);
        break;
      }
    }
  }

  // animation 时长不纳入检查：装饰性循环动画各有节奏，收敛收益低、噪音大。
  // 真正影响交互手感的是 transition，已在上面按 5 档严格约束。

  // ---- z-index ----
  for (const m of text.matchAll(/z-index:\s*(-?[0-9]+)/g)) {
    const val = parseInt(m[1], 10);
    if (val < 0) continue;
    // View Transition 伪元素在顶层渲染，规范要求高位值，豁免
    const around = text.slice(Math.max(0, m.index - 220), m.index + 60);
    if (around.includes('::view-transition')) continue;
    if (val >= 999) { push(magicZ, src, m.index, String(val)); continue; }
    if (val >= 40 && !ALLOWED_Z_INDEX.has(val)) push(magicZHigh, src, m.index, String(val));
  }
}

const summary = {
  generatedAt: new Date().toISOString(),
  files: files.length,
  counts: Object.fromEntries(rules.map((r) => [r.id, r.hits.length])),
};

if (AS_JSON) {
  console.log(JSON.stringify({ summary, rules }, null, 2));
} else if (WRITE_BASELINE) {
  writeFileSync(BASELINE_PATH, JSON.stringify(summary, null, 2) + '\n');
  console.log(`基线已写入 ${BASELINE_PATH}`);
  for (const r of rules) console.log(`  ${r.id.padEnd(24)} ${r.hits.length}`);
} else {
  console.log(`扫描 ${files.length} 个 CSS 文件`);
  for (const r of rules) {
    const flag = r.hits.length === 0 ? 'OK  ' : 'WARN';
    console.log(`  [${flag}] ${r.id.padEnd(24)} ${String(r.hits.length).padStart(4)}  ${r.desc}`);
    if (r.hits.length && !REPORT_ONLY && r.hits.length <= 12) {
      for (const h of r.hits) console.log(`         ${h.file}:${h.line}  ${h.value}  |  ${h.snippet}`);
    }
  }
}

// ---- 对照基线判失败 ----
if (!REPORT_ONLY && !WRITE_BASELINE && !AS_JSON) {
  if (!existsSync(BASELINE_PATH)) {
    console.log('\n未找到基线文件，先执行 --write-baseline 建立基线。');
  } else {
    const base = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
    const regressions = rules.filter((r) => (base.counts?.[r.id] ?? 0) < r.hits.length);
    if (regressions.length) {
      console.log('\n设计 token 回归（超出基线）：');
      for (const r of regressions) {
        console.log(`  ${r.id}: ${base.counts?.[r.id] ?? 0} -> ${r.hits.length}`);
      }
      process.exit(1);
    }
    const improved = rules.filter((r) => (base.counts?.[r.id] ?? 0) > r.hits.length);
    if (improved.length) {
      console.log('\n低于基线（可执行 --write-baseline 收紧）：');
      for (const r of improved) console.log(`  ${r.id}: ${base.counts?.[r.id]} -> ${r.hits.length}`);
    } else {
      console.log('\n与基线一致，无回归。');
    }
  }
}

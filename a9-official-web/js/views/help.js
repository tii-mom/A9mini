// 帮助页：把原介绍首页的规则、红皮书、验真与钱包入门整理成可到达的辅助入口。
import { t } from '../i18n.js';
import { escapeHtml } from '../format.js';
import { card, sectionHead } from '../ui.js';

const DOC_LINKS = [
  { href: './redpaper/', label: 'helpRedpaper', desc: 'v17.0 合约口径与资金流' },
  { href: './rules/', label: 'helpRules', desc: '条款与参与规则' },
  { href: './greenpaper/', label: 'helpVerify', desc: '代币分配与验真清单' },
  { href: 'https://app.a9.lat/terms.html', label: 'helpTerms', desc: '使用条款' },
  { href: 'https://app.a9.lat/privacy.html', label: 'helpPrivacy', desc: 'Cookie 与数据说明' },
  { href: './a9.json', label: 'helpDocs', desc: 'TEP-64 代币元数据' },
];

export function renderHelp() {
  const timeline = `<ol class="a9-timeline">
    <li><strong class="mono">0–6H</strong><span>${escapeHtml('头矿 6H · 5% 止损 / First 6H · 5% stop-loss')}</span></li>
    <li><strong class="mono">6–24H</strong><span>${escapeHtml('普通 18H · 10% 止损 / Later 18H · 10% stop-loss')}</span></li>
    <li><strong class="mono">24–36H</strong><span>${escapeHtml('12H 冲价 · ≥ 8/12 通关 / 12H push · pass at 8 of 12')}</span></li>
  </ol>`;

  const facts = `<dl class="a9-kpi-grid">
    <div class="a9-kv"><dt>最低锁仓 / Min lock</dt><dd class="mono">100 A9</dd></div>
    <div class="a9-kv"><dt>目标价走廊 / Corridor</dt><dd class="mono">1.30× – 2.00×</dd></div>
    <div class="a9-kv"><dt>单轮封顶 / Round cap</dt><dd class="mono">5×</dd></div>
    <div class="a9-kv"><dt>秒提 + 解锁 / Instant + vesting</dt><dd class="mono">20% + 14 天</dd></div>
    <div class="a9-kv"><dt>提前解押 / Early exit</dt><dd class="mono">退 85% · 烧 15%</dd></div>
    <div class="a9-kv"><dt>3 折急提 / Instant cashout</dt><dd class="mono">30% / 70% 烧</dd></div>
  </dl>`;

  // 教学沙盘：始终显示「示例」标识，与实时数据完全隔离，点按只改本地演示状态。
  const sandbox = `<section class="a9-sandbox" aria-labelledby="a9-sandbox-title">
    <header class="a9-sandbox-head">
      <h3 id="a9-sandbox-title">${escapeHtml('12H 通关试算 / 12H sandbox')}</h3>
      <span class="a9-demo-badge">示例 · DEMO</span>
    </header>
    <p class="a9-hint">${escapeHtml('点按 12 个时段模拟达标情况，达到 8 个即通关。本沙盘不读取也不写入任何真实数据。')}</p>
    <div class="a9-sandbox-board" role="group" aria-label="12H sandbox">
      ${Array.from({ length: 12 }, (_, i) => `<button type="button" class="a9-flag" data-action="sandbox-toggle" data-index="${i}"
        aria-pressed="false" aria-label="${escapeHtml(`第 ${i + 1} 小时`)}">${i + 1}</button>`).join('')}
    </div>
    <p class="a9-sandbox-result" data-sandbox-result role="status">0 / 12 · 未达标（自动止损）</p>
  </section>`;

  return `${sectionHead(t('helpTitle'), t('helpSub'))}
    ${card(`${sectionHead(t('helpMechanism'))}${timeline}${facts}`, { className: 'a9-help-card' })}
    <div class="a9-help-grid">
      <article class="a9-card">
        <h3>${escapeHtml(t('helpRiskTitle'))}</h3>
        <p>${escapeHtml(t('helpRiskBody'))}</p>
      </article>
      <article class="a9-card">
        <h3>${escapeHtml(t('vesting'))}</h3>
        <p>${escapeHtml(t('helpUnlockBody'))}</p>
      </article>
      <article class="a9-card">
        <h3>${escapeHtml(t('poolBase'))}</h3>
        <p>${escapeHtml(t('helpCapBody'))}</p>
      </article>
    </div>
    <section class="a9-card a9-wallet-guide" aria-labelledby="a9-wallet-guide-title">
      <h3 id="a9-wallet-guide-title">${escapeHtml(t('helpWallet'))}</h3>
      <ol>
        <li>${escapeHtml('安装支持 TON 的钱包（OKX Web3 / Bitget / TokenPocket 等），手抄助记词并离线保存；官方永远不会索要助记词。')}</li>
        <li>${escapeHtml('从交易所买入 GRAM 并经 TON 网络提到个人钱包；建议至少 1.5 GRAM，覆盖 0.99 GRAM 体验箱与链上 Gas，合约余量自动退回。')}</li>
        <li>${escapeHtml('在微信/QQ 内置浏览器中点击右上角「···」选择在默认浏览器打开，再连接钱包完成签名验证。')}</li>
      </ol>
      <p class="a9-hint">${escapeHtml('TON 是区块链名称，GRAM 是本链原生币；A9 是协议代币。')}</p>
    </section>
    ${sandbox}
    <div class="a9-doc-links">
      ${DOC_LINKS.map((doc) => `<a class="a9-doc-link" href="${doc.href}">
        <strong>${escapeHtml(t(doc.label))}</strong><span>${escapeHtml(doc.desc)}</span></a>`).join('')}
    </div>`;
}

# a9-mini-app — A9（v17.3 · 纯任天堂第一方触感版）

Telegram Mini App 静态前端，适配 **v17.3 涨价解锁协议**，采用**纯正任天堂第一方触感 UI**（雪白中性面 `#F4F5F8` / 任天堂正红 `#E60012` / Switch 深石墨炭暗夜主题 `#121318`），零渐变、零发光、纯平实体触感层级与统一矢量图标，面向手机竖屏（390×844 及 320px 窄屏）与横屏安全区自适应。

## 核心架构与特性

- **视觉与交互护栏**：90% 洁净中性底色 + 8% 任天堂正红 `#E60012` 行动焦点 + 2% 任天堂四色语义规范（晴空蓝 / 翡翠绿 / 金币金 / 莓红），默认雪白亮色主题（`data-theme="light"`），支持切换石墨暗夜主题（`data-theme="dark"`），内置可选触感交互音效与震动反馈；购箱、集市买卡与合成写入操作由 `tx-ux.js` 全局单槽防重锁与 `sessionStorage` 恢复提示护航，`bot/a9_bot.py` 内置 `TokenRedactFilter` 对日志中的 Telegram Bot Token 进行脱敏。
- **四个主导航（`冲关 / 金库 / 市场 / 战队`）**：
  - **冲关（`#/round`）**：当前关卡的实时倒计时、三段阶段轨（头矿 6H → 锁仓 18H → 冲价 12H）、12 面旗冲价印章盘、本关奖池与锁仓/提前解押入场确认流程。
  - **金库（`#/rewards`，别名 `#/claim`）**：轮次可领取金额、票据解锁与冲关卡分开显示。推广卡发放后在「我的冲关卡」查看。旧推广余额及已知编号的历史单保留只读查询，可用 `#/claim?claimId=<旧单编号>` 打开。
  - **市场（`#/market`，别名 `#/internal/market`）**含宝箱 / Chests、交易 / Trade（`?tab=cards`）与合成 / Fusion（`?tab=fuse`）。交易分为买卡 / Buy、卖卡 / Sell、订单 / Orders，卖卡动作称「寄售」。六档付费宝箱（0.99–500 GRAM）固定 A9 到钱包，随箱冲关卡到金库。服务端目录待同步时显示重试。
  - **战队（`#/team`）**：邀请分享（`#/team/invite`）、好友购箱与通关冲关卡返佣、认证群、五阶免费任务宝箱与空投公示。可交易卡可用于锁仓或在市场卖出。
- 历史 `#/gallery`、`#/gallery/:id` 与 `startapp=gallery_*` 继续导向 `#/profile`。按项目约定保留 `assets/boxheads/` 的 37 个文件。
- **严格模式隔离**：默认开启本地演示模式（按需懒加载 `demo-data.js`）；`?mode=live` 为真实只读模式，不混用任何演示金额、演示凭证或假哈希。

## 合成与奖励显示

- 合成台和规则指南读取同一份服务端配方（`/api/config → questCards.fusionRecipes`）。T1 到 T5 依次消耗 `10 / 15 / 20 / 25` 张同档卡及 `5 / 20 / 200 / 1,000 A9` 合成费。用户自付链上网络费。配方缺失或非法时暂停新合成，仍可核验旧付款单。
- 新人免费 20 张绑定 T1 可合出最多 2 张绑定 T2。绑定 T2 不能挂售或继续合成，需自备 `1,000 A9` 才能锁仓，单轮占总 3 个槽之一。单轮 1 个免费白卡名额只计 `NEWBIE_FREE`。
- Live 的商品、卡片和订单以 Worker 回包为准。Demo 对照同一份商品规则模拟固定 A9 到钱包和冲关卡入金库，演示合成扣减模拟 A9。历史推广余额仅供核对。
- 奖励档位、发卡渠道、迁移及告警配置见 [Worker 说明](../worker/README.md)。

## 本地验证

在仓库根目录运行。浏览器检查覆盖 390×844 与 320×844、中英文、浅色和深色主题。Demo 可做交互演示，Live 验收使用只读数据或测试夹具。

```bash
node --test a9-mini-app/js/promo-frontend-alignment.test.mjs a9-mini-app/js/a9-m2-quest-cards.test.mjs
node --test a9-mini-app/js/*.test.mjs
(cd a9-mini-app && node dev-server.mjs)
```

## 关键文件结构

| 文件 | 职责 |
| --- | --- |
| `css/tokens.css` | 雪白亮色 / 石墨暗夜设计变量与 Telegram 四向安全区适配 |
| `css/animations.css` | 钢印盖章、底栏弹性起跳等克制动效（遵循 `prefers-reduced-motion` 与减弱动态设置） |
| `css/components.css` | 任天堂精工实体卡片、Switch 菜单分组、12 格印章、键帽按钮、滑块与悬浮底栏 |
| `css/wealthverse.css` | 广场焦点卡、12H 印章簿与回本推演器等专项样式 |
| `css/game.css` | 宝箱商城货架、购箱小票、SBT 收藏凭证、设置主题预览与开箱演出样式 |
| `js/paper-art.js` | 任天堂第一方多色粗描边功能图标与奖池宝箱矢量图 |
| `js/chest-art.js` | 6 档分层矢量宝箱资产库（青铜 / 白银 / 黄金 / 白金 / 钻石 / 传说） |
| `assets/boxheads/` | 按项目约定保留的角色、卡背与素材清单 |

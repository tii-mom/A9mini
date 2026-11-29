# RC1 准备期只读核查包 · 2026-11-29 上海时间
候选 release/a9-rc1 @ 88f4b4b。结论为准备期尚未通过。以下查询均为本次观测，不代表之后的链上或部署状态。

## 基线实跑
| 命令（相对仓库根） | 退出码 | 实际结果 |
|---|---:|---|
| node --test a9-mini-app/js/batch-a-live-guard.test.mjs a9-mini-app/js/v15-tx.test.mjs worker/tests/*.test.mjs ops/scripts/selftest.mjs | 0 | 95 通过，0 失败，0 跳过 |
| python3 -m unittest a9-mini-app/bot/test_a9_bot.py | 0 | 5 通过 |
| v17、v16 各执行 shasum -a 256 -c ci/artifacts.sha256 | 各 0 | 两套各 4/4 匹配 |
| 在候选提交的临时副本分别运行 acton test | 各 0 | v17 16 项通过，v16 15 项通过，各 2 个测试文件 |
| 在 ops 运行 node scripts/deploy-v15.mjs --protocol v17 --profile mainnet --strict --dry-run | 1 | 1 次主网预检未通过，10 条错误，readyForExecute、readyForExternalDeployment、readyForPayouts 均为 false |

预检报出 A9_METADATA_URI、A9_KEEPER_ADDRESS、A9_TEAM_WALLET_ADDRESS、主网 RPC key、部署及金库钱包未就绪，以及 RPC_KEY_MISSING、BUNDLE_METADATA_MISMATCH、SIGNER_MANIFEST_REQUIRED、METADATA_PROBE_FAILED。由签名运维在签名主机加载受控环境、校验公开签名清单及 metadata 后重跑同一 dry-run，归档脱敏结果。

复现差异：第一次 git archive 临时检出未包含本地锁定 build 文件，两个哈希检查均退出 1，Node 的 ops 自检也失败。上表的哈希和 Node 为原工作区复跑结果。Acton 测试在临时副本完成。仅有源码归档无法复现完整候选包，发布负责人须把已验哈希的产物纳入候选清单。

## 生产现状
- 配置核对来源为 worker/wrangler.toml 的 production 段与 ops/deploy-console/bundle-mainnet-v17.0.json。Master、Controller、商城及推广两个热钱包的公开地址一致。
- TonAPI 主网 /v2/accounts/{address} 查询四个合约相关地址（Master、Controller、treasuryJettonWallet、rcJettonWallet）全部返回 nonexist；deployer、treasury、keeper/roundOpener、teamWallet、presaleHotWallet、promoHotWallet 也均为 nonexist，账户 GRAM 余额字段均为 0。TonCenter 补查得到 Controller、rcJettonWallet 为 uninitialized，其余并发请求被 429 限流。
- 因此本次查询未见预期地址上的活跃合约。get_jetton_data、get_wallet_data、get_protocol_state 三个 TonAPI 方法查询均为 HTTP 404。铸币、弃权及注资无成功证据；Controller 的 A9 余额、currentRoundId 均不可读，不能填 0。不能据此认定历史从未发生过交易。
- 生产 D1 a9mini-v15-prod 的 d1_migrations 有 13 条连续记录，0001 至 0013，0014 至 0018 未登记。SELECT 退出 0，rows_written=0，changed_db=false。1A 基础清单尚差 0014、0015；增量三项应分别按功能依赖验收。实际表结构与历史手工漂移仍待核。
- Cloudflare 生产部署列表读取退出 0。最新部署 2026-11-25 11:14:56 上海时间，版本 0f9eb2bc-1fa9-4eab-a210-7c677b2ce58a 承接 100% 流量。读取版本绑定，三个 Worker 开关均为字符串 0。公网 /api/health、/api/config 和前端 runtime-config.js 本次均返回 HTTP 403。实际端到端健康、前端最终注入值和该线上版本对应的 Git 提交仍待补证。

| 本次查询对象 | 主网地址 |
|---|---|
| jettonMaster | EQDyBUBbZ40uzMoLd5LU-WJsn4H1dbHoVNSMXvAsN7PNCsI2 |
| roundController | EQBlX8SWerEBsIgILp3uMURwth4t8HSi_A1nC_glHv8zKnm2 |
| treasuryJettonWallet | EQCOkJLAARv-bVs0IANoOv7yz983iTWahzS0WBwrd1JrJYlH |
| rcJettonWallet | EQBlehKY4UPCFc9nOi4RzQmYunaoXxgoSt8Rw4WOzCTojO4a |
| deployer | UQBqTR8EYSz-uNKIBODC-3z0vOFlqoBGzLJb38wJOvCuiwbX |
| treasury | UQCOoxmYvHU7OmvLOWGGSAS7RKalF-2lI_M1S6I1Dx0stW7e |
| keeper | UQA1vS1TvBUBEr0jTEBDbexKsDIL_74tOfleC08UmU32dLOI |
| roundOpener | UQA1vS1TvBUBEr0jTEBDbexKsDIL_74tOfleC08UmU32dLOI |
| teamWallet | UQCJGnTxROjaSiuY-gXDzeoIhZy8W1_x_74H3SxbggZM0Qyf |
| presaleHotWallet | UQA0lNLvLrVVnmpwj6gkxOmKQX-TzGS5QrJZOYjOi4DWrCHG |
| promoHotWallet | UQC4L819s6ENEWU51X1kAZ2lrFESvW670z_ziRa1sZyzQilQ |

### 业主或获准运维的只读复核命令
在 worker 目录执行下列 Cloudflare 查询。D1 的 execute 是 SQL 查询子命令，此处仅发 SELECT。健康和前端请求请在获准访问的网络复核，并在实际 Telegram 页面读取最终运行配置。

```sh
wrangler deployments list --env production
wrangler versions view 0f9eb2bc-1fa9-4eab-a210-7c677b2ce58a --env production
wrangler d1 execute a9mini-v15-prod --env production --remote --command 'SELECT id,name,applied_at FROM d1_migrations ORDER BY id'
curl -fsS https://api.a9.lat/api/health
curl -fsS https://api.a9.lat/api/config
curl -fsS https://app.a9.lat/js/runtime-config.js
# 从上表复制公开地址填入相应变量
curl -fsS "https://tonapi.io/v2/accounts/$MASTER"
curl -fsS "https://tonapi.io/v2/blockchain/accounts/$MASTER/methods/get_jetton_data"
curl -fsS "https://tonapi.io/v2/blockchain/accounts/$RC_WALLET/methods/get_wallet_data"
curl -fsS "https://tonapi.io/v2/blockchain/accounts/$CONTROLLER/methods/get_protocol_state"
```

## 未完成事项与责任角色
| 截点 | 主责 | 待关闭事项与签收物 |
|---|---|---|
| 波次 2 前 | 发布负责人、QA | 候选产物清单、隔离环境演练、旧客户端与深链、窄屏双语验收、回退演练、实际部署提交与有效配置读回 |
| 波次 2 前 | D1 运维 | 备份隔离恢复、逐文件授权及迁移验收、表和索引与历史余额核对 |
| 波次 2 前 | 签名运维、业主 | 严格预检通过、5 / 3 GRAM 储备、角色合设确认、1B 铸币到账再弃权、注资回执、1C 只读验收及金库四用途授权台账 |
| 波次 2 前 | 前端、Worker、资金运维 | 实现并验收动作隔离，选择团队灰度与资金暴露控制方案，核验热钱包独立、库存、心跳、告警、退款和暂停出账能力 |
| 波次 2 放量前 | QA、财务复核、Bot 运维、业主 | 四类业务对账，未解释差额为零；独立 Webhook 授权、凭证隔离、入口与播报验证、放量窗口及值守签收 |
| 波次 3 前 | 行情运维、业主 | 建池、锁定池地址和最低流动性，首轮参考价连续采样，结算窗口完整性与异常演练 |
| 波次 3 前 | 合约运维、后端、QA | 实际 W5 签名入口演练，返佣/空投终局证据接入、重算和幂等验收；核实资金、轮次、超时中止、签名动作扩容及预言截止时间 |
| 每次切换 | 发布负责人、业主 | 指定实名执行人及复核人，归档已通过的上一波次证据，另签本波次权限 |

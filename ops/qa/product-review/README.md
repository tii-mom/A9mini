# 第二批候选复验

从候选仓库运行。需要 Git、Node 24、Python 3、Google Chrome 、Playwright 和 Acton 1.1.0。先用 npm 将 playwright 安装到本机独立目录，再把该目录的 node_modules 加入 NODE_PATH。浏览器仅访问本地测试服务。

    sh ops/qa/product-review/run.sh

历史战报脚本自动判定 13 组用例。fresh 和 layout 另外输出第 1 关链接、英文票据金额、12 组视口文字边界及截图，供人工复核。预期为只读模式、7/12、未通关、目标价 $0.011100、已到账奖金 42 A9，文字横向越界为 0。增长反例交换事件顺序后的分组应相同，无法对应发起人的观看贡献应为 0。每次运行结果在 output/product-review-* 下。

    (cd v17 && acton build && shasum -a 256 -c ci/artifacts.sha256)
    (cd v16 && acton build && shasum -a 256 -c ci/artifacts.sha256)
    node --test --test-concurrency=1 a9-mini-app/js/*.test.mjs worker/tests/*.test.mjs ops/scripts/selftest.mjs
    python3 -m unittest a9-mini-app/bot/test_a9_bot.py

原始工作区的测试结果记录在本地。产品审查截图可在清理历史资料之前的 Git 提交中查阅。

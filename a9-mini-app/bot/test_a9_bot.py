#!/usr/bin/env python3
"""Unit tests for a9_bot.py round payload validation and rendering."""

import asyncio
import importlib.util
from pathlib import Path
import unittest


BOT_PATH = Path(__file__).resolve().with_name("a9_bot.py")


def load_bot_module():
    spec = importlib.util.spec_from_file_location("a9_bot_under_test", BOT_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestA9BotRoundStates(unittest.TestCase):
    def setUp(self):
        self.mod = load_bot_module()

    def _run_case(self, payload):
        async def fake_fetch(_path, timeout=4):
            return payload

        self.mod.fetch_json = fake_fetch

        async def _collect():
            summary = await self.mod.current_round_summary()
            start_text = await self.mod.render_start()
            round_text = await self.mod.render_round()
            return summary, start_text, round_text

        return asyncio.run(_collect())

    def test_unavailable_and_malformed_payloads(self):
        cases = [
            None,
            {"bad": 1},
            ["bad"],
            [{}],
            [{"state": "STAKING_OPEN"}],
            [{"roundId": 0, "state": "STAKING_OPEN"}],
            [{"roundId": True, "state": "STAKING_OPEN"}],
            [{"roundId": 1}],
            [{"roundId": 1, "state": {}}],
            [{"roundId": 1, "state": ["STAKING_OPEN"]}],
            [{"roundId": "²", "state": "STAKING_OPEN"}],
            [{"roundId": "١", "state": "STAKING_OPEN"}],
        ]
        for payload in cases:
            with self.subTest(payload=payload):
                summary, start_text, round_text = self._run_case(payload)
                self.assertEqual(summary["status"], "unavailable")
                self.assertEqual(summary["state"], self.mod.PENDING)
                self.assertIn("暂不可达或返回数据异常", start_text)
                self.assertIn("暂不可达或返回数据异常", round_text)
                self.assertNotIn("蓄水筹备中", start_text)

    def test_unopened_payloads(self):
        for payload in ([], [{"roundId": 1, "state": "UNOPENED"}]):
            with self.subTest(payload=payload):
                summary, start_text, _ = self._run_case(payload)
                self.assertEqual(summary["status"], "unopened")
                self.assertEqual(summary["state"], self.mod.STATE_LABELS["UNOPENED"])
                self.assertIn("蓄水筹备中", start_text)
                self.assertIn("固定 A9 直发买家钱包，保底冲关卡与额外掉卡直入金库", start_text)
                self.assertIn("3×T2 创世冲关卡", start_text)
                self.assertNotIn("5,000 A9 创世金库", start_text)
                self.assertNotIn("8% 返佣", start_text)
                self.assertNotIn("6% 返佣", start_text)
                self.assertNotIn("纯区间随机开箱", start_text)

    def test_log_token_redaction_and_noisy_logger_levels(self):
        import io
        import logging

        secret = "123456:ABC-SecretToken_99xyz"

        # 1) TokenRedactFormatter 统一脱敏消息正文与异常堆栈且保留 % 原样
        fmt_stream = io.StringIO()
        fmt_handler = logging.StreamHandler(fmt_stream)
        fmt_handler.setFormatter(self.mod.TokenRedactFormatter("[a9-bot] %(levelname)s %(message)s"))
        fmt_logger = logging.getLogger("a9_bot_formatter_probe")
        fmt_logger.handlers = [fmt_handler]
        fmt_logger.setLevel(logging.INFO)
        fmt_logger.propagate = False
        try:
            raise RuntimeError(f"POST https://api.telegram.org/bot{secret}/getUpdates failed")
        except RuntimeError:
            fmt_logger.exception("polling failed at %s%% on bot%s", 100, secret)
        fmt_out = fmt_stream.getvalue()
        self.assertIn("polling failed at 100% on bot<REDACTED>", fmt_out)
        self.assertNotIn("100%%", fmt_out)
        self.assertIn("bot<REDACTED>", fmt_out)
        self.assertNotIn(secret, fmt_out)

        # 2) TokenRedactFilter 兼容外部挂载且不损坏 % 也不泄漏 exc_info
        flt_stream = io.StringIO()
        flt_handler = logging.StreamHandler(flt_stream)
        flt_handler.addFilter(self.mod.TokenRedactFilter())
        flt_logger = logging.getLogger("a9_bot_redact_probe")
        flt_logger.handlers = [flt_handler]
        flt_logger.setLevel(logging.INFO)
        flt_logger.propagate = False
        try:
            raise RuntimeError(f"https://api.telegram.org/bot{secret}/sendMessage")
        except RuntimeError:
            flt_logger.exception("HTTP Request %s%%: POST https://api.telegram.org/bot%s/getMe", 50, secret)
        flt_out = flt_stream.getvalue()
        self.assertIn("HTTP Request 50%: POST https://api.telegram.org/bot<REDACTED>/getMe", flt_out)
        self.assertNotIn("50%%", flt_out)
        self.assertNotIn(secret, flt_out)
        for noisy in ("httpx", "httpcore", "urllib3", "telegram"):
            self.assertEqual(logging.getLogger(noisy).level, logging.WARNING)

    def test_active_payloads(self):
        for round_id in (1, "2"):
            payload = [
                {
                    "roundId": round_id,
                    "state": "STAKING_OPEN",
                    "targetPriceUsdE8": "20000000",
                    "twap24hUsdE8": "10000000",
                    "qualifiedCandles": 8,
                }
            ]
            with self.subTest(round_id=round_id):
                summary, start_text, round_text = self._run_case(payload)
                self.assertEqual(summary["status"], "active")
                self.assertEqual(summary["round"], f"#{round_id}")
                self.assertEqual(summary["qualified"], "8/12")
                self.assertEqual(summary["twap_label"], "24H 参考均价")
                self.assertIn(f"#{round_id}", start_text)
                self.assertIn("24H 参考均价", start_text)
                self.assertIn("$0.2000", start_text)
                self.assertIn("8/12", round_text)

    def test_1h_price_preferred_over_24h_twap(self):
        payload = [
            {
                "roundId": 4,
                "state": "OBSERVING",
                "targetPriceUsdE8": "30000000",
                "priceUsdE8": "31500000",
                "priceValid": True,
                "twap24hUsdE8": "25000000",
                "qualifiedCandles": 9,
            }
        ]
        summary, start_text, round_text = self._run_case(payload)
        self.assertEqual(summary["twap_label"], "1H 均价")
        self.assertEqual(summary["twap"], "$0.3150")
        self.assertIn("1H 均价", start_text)
        self.assertIn("$0.3150", start_text)
        self.assertIn("9/12", round_text)

    def test_status_button_routes_to_round_or_report_bilingual(self):
        zh_unknown_label, zh_unknown_url = self.mod.build_status_button({"status": "unavailable"}, lang="zh")
        en_unknown_label, en_unknown_url = self.mod.build_status_button({"status": "unavailable"}, lang="en")
        self.assertEqual(zh_unknown_label, "查看轮次状态")
        self.assertEqual(en_unknown_label, "View Round Status")
        self.assertIn("startapp=round", zh_unknown_url)
        self.assertNotIn("startapp=market", zh_unknown_url)
        self.assertIn("startapp=round", en_unknown_url)

        zh_known_label, zh_known_url = self.mod.build_status_button({"status": "active", "round_id": 2}, lang="zh")
        en_known_label, en_known_url = self.mod.build_status_button({"status": "active", "round_id": 2}, lang="en")
        self.assertEqual(zh_known_label, "查看第 #2 关战报")
        self.assertEqual(en_known_label, "View Stage #2 Report")
        self.assertIn("startapp=round_2", zh_known_url)
        self.assertIn("startapp=round_2", en_known_url)


if __name__ == "__main__":
    unittest.main()

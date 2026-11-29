#!/usr/bin/env python3
"""
A9 第二批增长试点离线查询与演算脚本（纯 Python 3 标准库，零生产埋点、零外部依赖）。
沿用第一批 D（output/acceptance/product-review-20261129/1/D/d3-reconcile-drill.py）已修正口径：
- 有效观看：仅可见前台的 slot_inspect / settlement_view；排除员工、后台轮询与不可见页面
- 稳定标识：仅 tg_consented 计入留存分母；匿名会话单独统计并披露标识覆盖率
- 七日回访（D7）：仅纳入成熟样本（D0 <= reportDateUtc - 7 days），自然与激励分组独立核算
- 来源归因：自推（referrerKey == userKey）作废；分享带来有效新观看 = 有效归因新观看去重人数 / 发起分享去重人数
- 成本口径：A9 奖励、GRAM 与现金成本分列；仅当实际 D7 > 基线预期 D7 时计算增量成本，否则标注“无正增量”
"""

import json
import sys
from datetime import datetime, timedelta
from fractions import Fraction
from pathlib import Path

A9_RAW = 1_000_000_000
GRAM_NANO = 1_000_000_000
EFFECTIVE_VIEW_EVENTS = {"slot_inspect", "settlement_view"}


def parse_day(day_str: str) -> datetime:
    return datetime.strptime(day_str, "%Y-%m-%d")


def fmt_a9(raw_val: int) -> str:
    whole, frac = divmod(abs(raw_val), A9_RAW)
    sign = "-" if raw_val < 0 else ""
    if frac == 0:
        return f"{sign}{whole:,} A9"
    return f"{sign}{whole:,}.{f'{frac:09d}'.rstrip('0')} A9"


def compute_pilot_report(data: dict) -> dict:
    report_day = parse_day(data["_meta"]["reportDateUtc"])
    mature_cutoff = report_day - timedelta(days=7)

    excluded_staff = 0
    excluded_bg_poll = 0
    self_ref_invalidated = 0
    anon_effective_sessions = set()
    consented_visitors = set()
    sharers = set()
    effective_records = []

    for ev in data["events"]:
        if ev.get("isStaff"):
            excluded_staff += 1
            continue
        if ev.get("isBackgroundPoll") or ev.get("visibility") != "visible":
            excluded_bg_poll += 1
            continue

        uid = ev["userKey"]
        id_type = ev["identityType"]
        ev_type = ev["eventType"]
        ref = ev.get("referrerKey")
        if ref and ref == uid:
            self_ref_invalidated += 1
            effective_ref = None
        else:
            effective_ref = ref

        if ev_type == "share_panel_open" and id_type == "tg_consented":
            sharers.add(uid)
            continue

        if id_type != "tg_consented":
            if ev_type in EFFECTIVE_VIEW_EVENTS:
                anon_effective_sessions.add((uid, ev["utcDay"]))
            continue

        if ev_type in {"round_view", *EFFECTIVE_VIEW_EVENTS}:
            consented_visitors.add(uid)

        if ev_type in EFFECTIVE_VIEW_EVENTS:
            effective_records.append({
                "userKey": uid,
                "utcDay": ev["utcDay"],
                "roundId": ev["roundId"],
                "source": ev["source"],
                "referrerKey": effective_ref,
                "rewarded": bool(ev["rewarded"]),
            })

    users = {}
    for rec in sorted(effective_records, key=lambda r: (r['utcDay'], r['roundId'], r['source'], r['rewarded'], r['referrerKey'] or '')):
        uid = rec["userKey"]
        if uid not in users:
            users[uid] = {
                "days": set(),
                "rounds": set(),
                "firstDay": rec["utcDay"],
                "firstSource": rec["source"],
                "firstReferrer": rec["referrerKey"],
                "rewarded": rec["rewarded"],
            }
        u = users[uid]
        u["days"].add(rec["utcDay"])
        u["rounds"].add(rec["roundId"])
        if rec["utcDay"] < u["firstDay"]:
            u["firstDay"] = rec["utcDay"]
            u["firstSource"] = rec["source"]
            u["firstReferrer"] = rec["referrerKey"]

    d7_groups = {
        "organic_no_reward": {"mature": [], "retained": []},
        "rewarded": {"mature": [], "retained": []},
    }
    immature = []
    source_breakdown = {}

    for uid, u in sorted(users.items()):
        src = u["firstSource"]
        source_breakdown[src] = source_breakdown.get(src, 0) + 1
        d0 = parse_day(u["firstDay"])
        if d0 > mature_cutoff:
            immature.append(uid)
            continue
        grp = "rewarded" if u["rewarded"] else "organic_no_reward"
        d7_groups[grp]["mature"].append(uid)
        if (d0 + timedelta(days=7)).strftime("%Y-%m-%d") in u["days"]:
            d7_groups[grp]["retained"].append(uid)

    d7_summary = {}
    for k, g in d7_groups.items():
        denom = len(g["mature"])
        ret = len(g["retained"])
        d7_summary[k] = {
            "matureDenominator": denom,
            "d7RetainedCount": ret,
            "d7RetentionRatePct": round(ret / denom * 100, 2) if denom else None,
        }

    attributed_new = sorted(uid for uid, u in users.items() if u["firstReferrer"] in sharers and u["firstSource"].startswith("share_"))
    effective_new_per_sharer = round(len(attributed_new) / len(sharers), 4) if sharers else None

    # 成本核算（沿用第一批 D：奖励 A9 / GRAM / 现金分列，净增 <= 0 标明“无正增量”）
    camp = data["pilotCostSample"]
    base_rate = Fraction(camp["organicBaseline"]["d7Retained"], camp["organicBaseline"]["matureCohort"])
    inc = camp["pilotRewarded"]["d7Retained"] - camp["pilotRewarded"]["matureCohort"] * base_rate
    raw_a9 = int(camp["pilotRewarded"]["a9SpentRaw"])
    gram = Fraction(int(camp["pilotRewarded"]["gramSpentNano"]), GRAM_NANO)
    cash = Fraction(camp["pilotRewarded"]["cashSpentUsdCents"], 100)

    return {
        "_meta": {
            "label": "演练数据（非生产埋点）",
            "reportDateUtc": data["_meta"]["reportDateUtc"],
            "matureCutoffUtc": mature_cutoff.strftime("%Y-%m-%d"),
        },
        "filteringAudit": {
            "totalRawEvents": len(data["events"]),
            "excludedStaffEvents": excluded_staff,
            "excludedBackgroundPollEvents": excluded_bg_poll,
            "selfReferralInvalidated": self_ref_invalidated,
            "anonEffectiveViewSessions": len(anon_effective_sessions),
            "identityCoverageRatePct": round(
                len(users) / (len(users) + len(anon_effective_sessions)) * 100, 2
            ) if (len(users) + len(anon_effective_sessions)) else 0.0,
        },
        "funnelAndRetention": {
            "consentedVisitors": len(consented_visitors),
            "effectiveViewers": len(users),
            "activationRatePct": round(len(users) / len(consented_visitors) * 100, 2) if consented_visitors else 0.0,
            "sourceBreakdown": source_breakdown,
            "immatureExcludedFromD7": immature,
            "d7ByGroup": d7_summary,
            "sharerCount": len(sharers),
            "attributedNewEffectiveViewers": attributed_new,
            "effectiveNewPerSharer": effective_new_per_sharer,
        },
        "incrementalCost": {
            "baselineD7RatePct": round(float(base_rate) * 100, 2),
            "pilotMatureCohort": camp["pilotRewarded"]["matureCohort"],
            "pilotActualD7": camp["pilotRewarded"]["d7Retained"],
            "expectedBaselineD7": float(camp["pilotRewarded"]["matureCohort"] * base_rate),
            "incrementalD7": float(inc),
            "status": "POSITIVE" if inc > 0 else "NO_POSITIVE_INCREMENT",
            "totalA9Spent": fmt_a9(raw_a9),
            "totalGramSpent": f"{float(gram):.2f} GRAM",
            "totalCashSpentUsd": f"${float(cash):.2f}",
            "incrementalA9PerD7": fmt_a9(round(raw_a9 / inc)) if inc > 0 else "无正增量",
            "incrementalGramPerD7": f"{float(gram / inc):.2f} GRAM" if inc > 0 else "无正增量",
            "incrementalCashUsdPerD7": f"${float(cash / inc):.2f}" if inc > 0 else "无正增量",
        },
    }


def main() -> None:
    base_dir = Path(__file__).resolve().parent
    sample_data = {
        "_meta": {"label": "演练数据", "reportDateUtc": "2026-11-29"},
        "events": [
            {"userKey": "staff_1", "identityType": "tg_consented", "eventType": "slot_inspect", "utcDay": "2026-11-21", "roundId": 2, "source": "share_round_2", "referrerKey": None, "rewarded": False, "visibility": "visible", "isStaff": True},
            {"userKey": "u_bg", "identityType": "tg_consented", "eventType": "slot_inspect", "utcDay": "2026-11-21", "roundId": 2, "source": "bot_status", "referrerKey": None, "rewarded": False, "visibility": "hidden", "isBackgroundPoll": True},
            {"userKey": "anon_s1", "identityType": "anonymous", "eventType": "slot_inspect", "utcDay": "2026-11-22", "roundId": 2, "source": "share_round_2", "referrerKey": "u_01", "rewarded": False, "visibility": "visible"},
            {"userKey": "u_01", "identityType": "tg_consented", "eventType": "slot_inspect", "utcDay": "2026-11-21", "roundId": 2, "source": "bot_status", "referrerKey": "u_01", "rewarded": False, "visibility": "visible"},
            {"userKey": "u_01", "identityType": "tg_consented", "eventType": "share_panel_open", "utcDay": "2026-11-21", "roundId": 2, "source": "bot_status", "referrerKey": None, "rewarded": False, "visibility": "visible"},
            {"userKey": "u_01", "identityType": "tg_consented", "eventType": "settlement_view", "utcDay": "2026-11-28", "roundId": 3, "source": "bot_status", "referrerKey": None, "rewarded": False, "visibility": "visible"},
            {"userKey": "u_02", "identityType": "tg_consented", "eventType": "slot_inspect", "utcDay": "2026-11-21", "roundId": 2, "source": "share_round_2", "referrerKey": "u_01", "rewarded": False, "visibility": "visible"},
            {"userKey": "u_03", "identityType": "tg_consented", "eventType": "round_view", "utcDay": "2026-11-21", "roundId": 2, "source": "share_round_2", "referrerKey": "u_01", "rewarded": False, "visibility": "visible"},
            {"userKey": "u_04", "identityType": "tg_consented", "eventType": "slot_inspect", "utcDay": "2026-11-22", "roundId": 2, "source": "squad_entry", "referrerKey": "u_01", "rewarded": True, "visibility": "visible"},
            {"userKey": "u_04", "identityType": "tg_consented", "eventType": "slot_inspect", "utcDay": "2026-11-29", "roundId": 3, "source": "squad_entry", "referrerKey": None, "rewarded": True, "visibility": "visible"},
            {"userKey": "u_05", "identityType": "tg_consented", "eventType": "slot_inspect", "utcDay": "2026-11-27", "roundId": 2, "source": "share_round_2", "referrerKey": "u_01", "rewarded": False, "visibility": "visible"},
        ],
        "pilotCostSample": {
            "organicBaseline": {"matureCohort": 100, "d7Retained": 25},
            "pilotRewarded": {"matureCohort": 100, "d7Retained": 35, "a9SpentRaw": str(10_000 * A9_RAW), "gramSpentNano": str(5 * GRAM_NANO), "cashSpentUsdCents": 0},
        },
    }

    if len(sys.argv) > 1:
        sample_data = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))

    report = compute_pilot_report(sample_data)
    out_json = base_dir / "growth-pilot-drill-report.json"
    out_json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

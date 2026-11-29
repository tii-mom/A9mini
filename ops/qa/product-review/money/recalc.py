"""A9 Batch 2 C-money-qa independent integer recalculation script.

Reads isolated fixtures from fixtures.json, computes all expected values strictly from
v17 protocol rules (RoundController.tolk, StakeTicket.tolk, types.tolk, chest-engine.mjs,
presale-hotwallet.mjs) in smallest integer units (nano-A9 / nano-GRAM), verifies 1-nano
conservation, and cross-checks against read-only Worker/Frontend source contracts.

Usage:
  python3 output/acceptance/product-review-20261129/2/C-money-qa/recalc.py
"""

import json
import pathlib
import re
import sys

HERE = pathlib.Path(__file__).resolve().parent
REPO_ROOT = next(parent for parent in HERE.parents if (parent / 'worker/src/chest-engine.mjs').is_file())

BPS = 10_000
IMMEDIATE_BPS = 2_000
INSTANT_DISCOUNT_BPS = 3_000
MIN_CLAIM_GAS_NANO = 220_000_000
MIN_DUAL_CLAIM_GAS_NANO = 340_000_000
CHEST_DELIVERY_GAS_NANO = 60_000_000
CHEST_REFUND_GAS_NANO = 30_000_000


def mul_div_floor(a: int, b: int, c: int) -> int:
    if c <= 0:
        raise ValueError("mul_div_floor division by zero")
    return (a * b) // c


def fmt_nano(raw, unit: str = "A9") -> str:
    if raw is None:
        return "null"
    v = int(raw)
    sign = "-" if v < 0 else ""
    abs_v = abs(v)
    whole = f"{abs_v // 1_000_000_000:,}"
    frac = f"{abs_v % 1_000_000_000:09d}".rstrip("0")
    return f"{sign}{whole}.{frac} {unit}" if frac else f"{sign}{whole} {unit}"


def fmt_estimated_a9(raw) -> str:
    if raw is None:
        return "—"
    amt = int(raw)
    cent = 10_000_000
    if 0 < amt < cent:
        return "<0.01 A9"
    rounded = ((amt + cent // 2) // cent) * cent
    return fmt_nano(rounded, "A9")


def independent_protocol_calc(case: dict) -> dict:
    rd = case["round"]
    tk = case["ticket"]
    now_sec = int(case["nowSec"])

    early = int(tk.get("earlyAmountRaw", "0"))
    late = int(tk.get("lateAmountRaw", "0"))
    principal = early + late
    total_stake = int(rd["totalStakeRaw"])
    reward_budget = int(rd["rewardBudgetRaw"])
    imm_bps = int(rd.get("immediateBps", IMMEDIATE_BPS))
    vest_sec = int(rd["vestingSeconds"])
    settled_at = int(rd["settledAt"])

    total_reward = (
        mul_div_floor(reward_budget, principal, total_stake)
        if rd["status"] == 2 and total_stake > 0
        else 0
    )
    immediate_reward = mul_div_floor(total_reward, imm_bps, BPS)
    locked_total = total_reward - immediate_reward

    unlocked_now = 0
    if locked_total > 0 and settled_at > 0 and now_sec > settled_at:
        elapsed = now_sec - settled_at
        unlocked_now = (
            locked_total
            if vest_sec == 0 or elapsed >= vest_sec
            else mul_div_floor(locked_total, elapsed, vest_sec)
        )

    principal_done = bool(tk.get("principalDone", False))
    immediate_claimed = bool(tk.get("immediateClaimed", False))
    locked_claimed = int(tk.get("lockedClaimedRaw", "0"))
    exited = bool(tk.get("exited", False))
    forfeited = bool(tk.get("forfeited", False))
    pending = bool(tk.get("pending", False))

    already_principal_received = principal if principal_done else 0
    already_imm_received = immediate_reward if immediate_claimed else 0
    settled_quota_total = already_imm_received + locked_claimed

    claimable_principal = principal if (not principal_done and not exited) else 0
    claimable_imm = immediate_reward if (not immediate_claimed and not exited) else 0
    new_locked_claimed_normal = max(unlocked_now, locked_claimed)
    claimable_linear = (
        unlocked_now - locked_claimed
        if (not forfeited and not exited and unlocked_now > locked_claimed)
        else 0
    )
    claimable_reward = (claimable_imm + claimable_linear) if (not forfeited and not exited) else 0
    claimable_total = claimable_principal + claimable_reward

    unvested = (
        locked_total - new_locked_claimed_normal
        if (not forfeited and not exited and locked_total > new_locked_claimed_normal)
        else 0
    )

    instant_extra_bonus = mul_div_floor(unvested, INSTANT_DISCOUNT_BPS, BPS) if unvested > 0 else 0
    instant_burn = unvested - instant_extra_bonus
    instant_total = claimable_total + instant_extra_bonus
    can_claim = (not pending) and (not exited) and (claimable_total > 0)
    can_instant_cashout = (not pending) and (not forfeited) and (not exited) and (unvested > 0)

    historical_cashout_unknown = False
    actual_locked_received = locked_claimed
    actual_reward_received = settled_quota_total
    burned_locked_actual = 0

    if forfeited:
        raw_burn = tk.get("cashoutBurnedRaw")
        raw_paid = tk.get("actualRewardReceivedRaw")
        has_burn = isinstance(raw_burn, str) and raw_burn.isdigit()
        has_paid = isinstance(raw_paid, str) and raw_paid.isdigit()
        if has_burn:
            burned_locked_actual = int(raw_burn)
            actual_locked_received = max(0, locked_claimed - burned_locked_actual)
            actual_reward_received = int(raw_paid) if has_paid else (already_imm_received + actual_locked_received)
        elif has_paid:
            actual_reward_received = int(raw_paid)
            actual_locked_received = max(0, actual_reward_received - already_imm_received)
            burned_locked_actual = max(0, locked_claimed - actual_locked_received)
        else:
            historical_cashout_unknown = True
            actual_locked_received = None
            actual_reward_received = None
            burned_locked_actual = None

    conservation = {
        "rewardSplitOk": (immediate_reward + locked_total == total_reward),
        "normalConservationOk": (
            True
            if (forfeited and historical_cashout_unknown)
            else (actual_reward_received + burned_locked_actual == total_reward)
            if forfeited
            else (already_imm_received + locked_claimed + claimable_reward + unvested == total_reward)
        ),
        "instantConservationOk": (
            True
            if forfeited
            else (already_imm_received + locked_claimed + claimable_reward + instant_extra_bonus + instant_burn == total_reward)
        ),
        "principalConservationOk": (already_principal_received + claimable_principal == principal),
    }
    if not all(conservation.values()):
        raise AssertionError(f"Conservation failed on {case['id']}: {conservation}")

    return {
        "principalRaw": str(principal),
        "totalRewardRaw": str(total_reward),
        "immediateRewardRaw": str(immediate_reward),
        "lockedTotalRaw": str(locked_total),
        "unlockedNowRaw": str(unlocked_now),
        "alreadyPrincipalReceivedRaw": str(already_principal_received),
        "alreadyImmReceivedRaw": str(already_imm_received),
        "lockedClaimedRaw": str(locked_claimed),
        "settledQuotaTotalRaw": str(settled_quota_total),
        "claimablePrincipalRaw": str(claimable_principal),
        "claimableRewardRaw": str(claimable_reward),
        "claimableTotalRaw": str(claimable_total),
        "unvestedRaw": str(unvested),
        "canClaim": can_claim,
        "canInstantCashout": can_instant_cashout,
        "instantExtraBonusRaw": str(instant_extra_bonus),
        "instantBurnRaw": str(instant_burn),
        "instantTotalRaw": str(instant_total),
        "historicalCashoutUnknown": historical_cashout_unknown,
        "actualLockedReceivedRaw": None if actual_locked_received is None else str(actual_locked_received),
        "actualRewardReceivedRaw": None if actual_reward_received is None else str(actual_reward_received),
        "burnedLockedActualRaw": None if burned_locked_actual is None else str(burned_locked_actual),
        "displayExactClaimable": fmt_nano(claimable_total),
        "displayEstClaimable": fmt_estimated_a9(claimable_total),
        "displayExactUnvested": fmt_nano(unvested),
        "displayEstUnvested": fmt_estimated_a9(unvested),
        "conservation": conservation,
    }


def audit_source_contracts(fixtures: dict) -> list:
    chest_engine = (REPO_ROOT / "worker/src/chest-engine.mjs").read_text(encoding="utf-8")
    vault_view = (REPO_ROOT / "a9-mini-app/js/quest/vault-view.js").read_text(encoding="utf-8")
    chest_view = (REPO_ROOT / "a9-mini-app/js/quest/chest-view.js").read_text(encoding="utf-8")
    checks = []

    for sku in fixtures["expectedChestCatalog"]:
        sid = sku["skuId"]
        assert int(sku["priceNano"]) + int(sku["deliveryFeeNano"]) == int(sku["totalPayNano"])
        assert int(sku["baseA9Raw"]) + int(sku["maxBoostA9Raw"]) == int(sku["maxA9Raw"])
        ok = (
            f"skuId: '{sid}'" in chest_engine
            and f"priceNano: '{sku['priceNano']}'" in chest_engine
            and f"totalPayNano: '{sku['totalPayNano']}'" in chest_engine
            and f"baseA9Raw: '{sku['baseA9Raw']}'" in chest_engine
            and f"maxBoostA9Raw: '{sku['maxBoostA9Raw']}'" in chest_engine
        )
        checks.append({"id": f"CATALOG_{sid}", "status": "PASS" if ok else "DIFF"})

    checks.extend([
        {
            "id": "UI_VAULT_HERO_RECEIVED",
            "status": "PASS" if ("q-vault-strip-received" in vault_view and "q-vault-overview-strip" in vault_view) else "GAP_PENDING_DEV_BUILD",
        },
        {
            "id": "UI_VAULT_INSTANT_EXTRA_VS_BURN",
            "status": "PASS" if ("q-cashout-extra-now" in vault_view and "q-cashout-burn" in vault_view and "instantBonusRaw" in vault_view) else "GAP_PENDING_DEV_BUILD",
        },
        {
            "id": "UI_VAULT_RECEIVED_PRINCIPAL_SCOPE",
            "status": "WARN_REWARD_ONLY_RECEIVED" if ("receivedBi += BigInt(acc.actualRewardReceivedRaw)" in vault_view and "principalDone" not in vault_view.split("q-vault-strip-received")[0].split("let receivedBi = 0n;")[-1]) else "PASS",
        },
        {
            "id": "UI_CHEST_WALLET_INIT_FEE_DISTINCTION",
            "status": "PASS" if ("钱包发起费" in chest_view and "异常 / 逾期退款扣费" in chest_view) else "GAP_PENDING_DEV_BUILD",
        },
        {
            "id": "UI_CHEST_FLOAT_FALLBACK_RISK",
            "status": "WARN_FLOAT_FALLBACK" if re.search(r"priceGram(?:Num)?\s*\+\s*feeGram(?:Num)?", chest_view) else "PASS",
        },
        {
            "id": "UI_CHEST_ORDER_COPY_AND_SUPPORT",
            "status": "PASS" if ("q-order-copy-id" in chest_view and "q-order-support-pending" in chest_view) else "GAP_PENDING_DEV_BUILD",
        },
    ])
    return checks


def main() -> int:
    fixtures = json.loads((HERE / "fixtures.json").read_text(encoding="utf-8"))
    results = {c["id"]: independent_protocol_calc(c) for c in fixtures["vaultCases"]}
    checks = audit_source_contracts(fixtures)

    print("=== A9 Batch 2 C-money-qa Independent Recalculation ===")
    for cid, e in results.items():
        print(
            f"{cid:<32} | claimable={fmt_nano(e['claimableTotalRaw']):<22} "
            f"| unvested={fmt_nano(e['unvestedRaw']):<22} "
            f"| extra={fmt_nano(e['instantExtraBonusRaw']):<20} "
            f"| burn={fmt_nano(e['instantBurnRaw']):<20}"
        )
    print("\n--- Contract & UI Readiness Checks ---")
    for chk in checks:
        print(f"[{chk['status']}] {chk['id']}")

    catalog_diffs = [c for c in checks if c["id"].startswith("CATALOG_") and c["status"] != "PASS"]
    return 1 if catalog_diffs else 0


if __name__ == "__main__":
    sys.exit(main())

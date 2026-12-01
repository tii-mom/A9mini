// Build unsigned v17.3 multisig messages against a read-only fork.
import "@acton/env"
import "@acton/build"
import "@acton/testing/assert"
import "@acton/io"
import "@acton/emulation/scripts"
import "@acton/types/transaction"
import "@acton/emulation/network"
import "@stdlib/strings"
import "@contracts/types"
import "@contracts/jetton/storage"

fun role(name: string): address {
    val a = env<address>(name)!;
    assert (a.getWorkchain() == BASECHAIN) throw Errors.WrongWorkchain;
    return a;
}

fun main() {
    val rc = role("A9_ROUND_CONTROLLER_ADDRESS");
    val action = env<string>("A9_OP_ACTION")!;
    val queryId = env<int>("A9_QUERY_ID")! as uint64;
    val account = scripts.fetchAccountState(rc)!.storage.state;
    assert (account is TlbAccountStateActive) throw Errors.BadInput;
    if (account.stateInit.code!.hash() != build("RoundController").hash()) {
        Assert.fail("controller does not match the active v17.3 code");
    }
    val state = net.runGetMethod<ProtocolStateView>(rc, "get_protocol_state");
    val pending = net.runGetMethod<Cell<PendingRoleUpdate>?>(rc, "get_pending_role_update");
    val gov = net.runGetMethod<GovernanceConfigView>(rc, "get_governance_config");
    var dest = rc;
    var amount = ton("0.1");
    var body: cell;
    if (action.equalTo("cancel-empty") || action.equalTo("emergency-abort")) {
        val rd = net.runGetMethod<RoundView>(rc, "get_round", [state.currentRoundId]);
        assert (rd.status == STATUS_ACTIVE) throw Errors.BadRoundStatus;
        if (action.equalTo("cancel-empty")) {
            assert (rd.totalStakeRaw == 0) throw Errors.RoundNotEmpty;
            body = CancelEmptyRound { queryId }.toCell();
        } else {
            assert ((blockchain.now() as uint64) < rd.stakeCloseAt) throw Errors.LockClosed;
            body = EmergencyAbortRound { queryId }.toCell();
        }
    } else if (action.equalTo("propose-role")) {
        assert (pending == null) throw Errors.UpdateAlreadyPending;
        body = ProposeRoleUpdate { queryId, keeper: role("A9_NEW_KEEPER"), roundOpener: role("A9_NEW_OPENER"), teamWallet: role("A9_NEW_TEAM") }.toCell();
    } else if (action.equalTo("accept-role")) {
        assert (pending != null) throw Errors.NoPendingUpdate;
        body = AcceptRoleUpdate { queryId }.toCell();
    } else if (action.equalTo("execute-role") || action.equalTo("cancel-role")) {
        assert (pending != null) throw Errors.NoPendingUpdate;
        if (action.equalTo("execute-role")) {
            val roles = pending!.load();
            assert (roles.newOpenerAccepted) throw Errors.RoleUpdateNotAccepted;
            assert (blockchain.now() >= roles.executeAfter) throw Errors.TooEarly;
            val rd = net.runGetMethod<RoundView>(rc, "get_round", [state.currentRoundId]);
            assert (rd.status != STATUS_ACTIVE) throw Errors.BadRoundStatus;
            assert (state.pendingTeamReleaseRaw == 0) throw Errors.PendingTeamPayoutExists;
            body = ExecuteRoleUpdate { queryId }.toCell();
        } else {
            body = CancelRoleUpdate { queryId }.toCell();
        }
    } else if (action.equalTo("retry-user-payout")) {
        val payoutId = env<int>("A9_PAYOUT_ID")! as uint32;
        val rec = net.runGetMethod<UserPayoutRecord?>(rc, "get_failed_payout", [payoutId]);
        assert (rec != null && rec!.amountRaw > 0) throw Errors.RecoveryNotFound;
        amount = MIN_RETRY_USER_PAYOUT_VALUE;
        body = RetryUserPayout { queryId, payoutId }.toCell();
    } else {
        assert (action.equalTo("top-up-pool") && state.endAt == 0) throw Errors.BadInput;
        val storage = Storage.fromCell(account.stateInit.data!);
        val cfg = storage.config.load();
        val aux = storage.aux.load();
        val owner = env<address>("A9_FUNDER_ADDRESS") ?? role("A9_ROUND_OPENER_ADDRESS");
        assert (owner == cfg.roundOpener || owner == gov.treasury) throw Errors.Unauthorized;
        dest = net.runGetMethod<address>(cfg.jettonMaster, "get_wallet_address", [owner]);
        val reward = env<int>("A9_REWARD_ADD_RAW")!;
        val team = env<int>("A9_TEAM_ADD_RAW")!;
        assert (reward >= 0 && team >= 0 && reward + team > 0 && aux.rewardFundedRaw + (reward as uint128) <= REWARD_POOL_LIMIT_RAW &&
            aux.teamFundedRaw + (team as uint128) <= TEAM_POOL_LIMIT_RAW) throw Errors.BadInput;
        val payload = buildTopUpPoolPayload(reward as uint128, team as uint128);
        amount = ton("0.4");
        body = AskToTransfer { queryId, jettonAmount: (reward + team) as coins, transferRecipient: rc,
            sendExcessesTo: owner, customPayload: null, forwardTonAmount: ton("0.15"),
            forwardPayload: beginCell().storeUint(1, 1).storeRef(payload).toSlice()
        }.toCell();
    }
    println("A9_GUARDRAIL {} {} {}", dest, amount, body);
}

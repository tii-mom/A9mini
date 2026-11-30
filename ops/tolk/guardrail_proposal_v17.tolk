// Build unsigned v17.1 multisig messages against a read-only fork.
import "@acton/env"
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
    val state = net.runGetMethod<ProtocolStateView>(rc, "get_protocol_state");
    val pending = net.runGetMethod<Cell<PendingRoleUpdate>?>(rc, "get_pending_role_update");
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
            body = EmergencyAbortRound { queryId }.toCell();
        }
    } else if (action.equalTo("propose-role")) {
        assert (pending == null) throw Errors.UpdateAlreadyPending;
        body = ProposeRoleUpdate { queryId, keeper: role("A9_NEW_KEEPER"), roundOpener: role("A9_NEW_OPENER"), teamWallet: role("A9_NEW_TEAM") }.toCell();
    } else if (action.equalTo("execute-role") || action.equalTo("cancel-role")) {
        assert (pending != null) throw Errors.NoPendingUpdate;
        if (action.equalTo("execute-role")) {
            assert (blockchain.now() >= pending!.load().executeAfter) throw Errors.TooEarly;
            val rd = net.runGetMethod<RoundView>(rc, "get_round", [state.currentRoundId]);
            assert (rd.status != STATUS_ACTIVE) throw Errors.BadRoundStatus;
            body = ExecuteRoleUpdate { queryId }.toCell();
        } else {
            body = CancelRoleUpdate { queryId }.toCell();
        }
    } else {
        assert (action.equalTo("top-up-pool") && state.endAt == 0) throw Errors.BadInput;
        val owner = role("A9_ROUND_OPENER_ADDRESS");
        val account = scripts.fetchAccountState(rc)!.storage.state;
        assert (account is TlbAccountStateActive) throw Errors.BadInput;
        val cfg = Storage.fromCell(account.stateInit.data!).config.load();
        assert (owner == cfg.roundOpener) throw Errors.Unauthorized;
        dest = net.runGetMethod<address>(cfg.jettonMaster, "get_wallet_address", [owner]);
        val reward = env<int>("A9_REWARD_ADD_RAW")!;
        val team = env<int>("A9_TEAM_ADD_RAW")!;
        val payload = beginCell().storeUint(OP_TOP_UP_POOL, 32).storeUint(reward, 128).storeUint(team, 128).endCell();
        amount = ton("0.4");
        body = AskToTransfer { queryId, jettonAmount: (reward + team) as coins, transferRecipient: rc,
            sendExcessesTo: owner, customPayload: null, forwardTonAmount: ton("0.15"),
            forwardPayload: beginCell().storeUint(1, 1).storeRef(payload).toSlice()
        }.toCell();
    }
    println("A9_GUARDRAIL {} {} {}", dest, amount, body);
}

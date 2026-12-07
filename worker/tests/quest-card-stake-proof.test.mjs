import test from 'node:test';
import assert from 'node:assert/strict';
import { TonCenterClient } from '../src/toncenter.mjs';
import { D1QuestCardEngine } from '../src/d1-quest-card-store.mjs';
import { createSqliteD1, MIGRATIONS } from './helpers/test-env.mjs';
import { cellFromBits, serializeBoc } from '../src/ton-cell.mjs';
import { createApiRouter } from '../src/api.mjs';
import { issueAdminSession } from '../src/admin-session.mjs';

test('Quest Card stake proof matches a finalized TicketAddStake to the exact server intent', async () => {
  const rc = '0:' + '1'.repeat(64);
  const walletAddress = '0:' + '2'.repeat(64);
  const ticketAddress = '0:' + '3'.repeat(64);
  const controllerJettonWallet = '0:' + '6'.repeat(64);
  const jettonMaster = '0:' + '7'.repeat(64);
  const hash = 'a'.repeat(64);
  const upstreamHash = 'b'.repeat(64);
  const messageHash = 'c'.repeat(64);
  const intent = { intentId: 'qsi_000000000123', walletAddress, roundId: 5, amountRaw: '100000000000', createdAt: 100 };
  const bits = (value, width) => BigInt(value).toString(2).padStart(width, '0');
  const body = await serializeBoc(cellFromBits(bits(0x52540301, 32) + bits(0x123, 64) + bits(5, 32) + bits(intent.amountRaw, 64) + '0'));
  const notificationBody = await serializeBoc(cellFromBits(
    bits(0x7362d09c, 32) + bits(0x123, 64) + bits(8, 4) + bits(intent.amountRaw, 64)
      + bits(2, 2) + bits(0, 1) + bits(0, 8) + bits(BigInt(`0x${'2'.repeat(64)}`), 256) + '0',
  ));
  const transaction = {
    account: ticketAddress, now: 101, hash, mc_block_seqno: 44,
    description: { aborted: false, compute_ph: { success: true }, action: { success: true } },
    in_msg: { source: rc, hash: messageHash, bounced: false, message_content: { body } },
  };
  const upstream = {
    account: rc, now: 101, hash: upstreamHash, mc_block_seqno: 43,
    description: { aborted: false, compute_ph: { success: true }, action: { success: true } },
    in_msg: { source: controllerJettonWallet, destination: rc, bounced: false, message_content: { body: notificationBody } },
    out_msgs: [{ source: rc, destination: ticketAddress, hash: messageHash }],
  };
  const client = new TonCenterClient({ apiBase: 'https://example.invalid/api/v2' });
  client.fetchUserJettonWallet = async (master, owner) => {
    assert.equal(master, jettonMaster);
    assert.equal(owner, rc);
    return { jettonWallet: controllerJettonWallet };
  };
  client.fetchUserTicket = async (_rc, owner, round) => {
    assert.equal(owner, walletAddress);
    assert.equal(round, intent.roundId);
    return { ticketAddress, roundId: round, amountRaw: intent.amountRaw };
  };
  let indexed = transaction;
  client._requestV3 = async (path) => {
    assert.match(path, /start_utime=100/);
    return new URLSearchParams(path.split('?')[1]).get('account') === rc
      ? { transactions: [upstream] }
      : { transactions: [indexed] };
  };
  assert.deepEqual(await client.verifyQuestCardStake(rc, intent, jettonMaster), { verified: true, txHash: hash });
  assert.deepEqual(await client.verifyQuestCardStake(rc, { ...intent, intentId: 'qsi_000000000124' }, jettonMaster), { verified: false, reason: 'STAKE_PAYER_MISMATCH' });
  assert.deepEqual(await client.verifyQuestCardStake(rc, { ...intent, amountRaw: '100000000001' }, jettonMaster), { verified: false, reason: 'STAKE_PAYER_MISMATCH' });
  indexed = { ...transaction, mc_block_seqno: undefined };
  assert.deepEqual(await client.verifyQuestCardStake(rc, intent, jettonMaster), { verified: false });
  indexed = { ...transaction, in_msg: { ...transaction.in_msg, source: walletAddress } };
  assert.deepEqual(await client.verifyQuestCardStake(rc, intent, jettonMaster), { verified: false });
  const foreignPayer = { ...upstream, in_msg: { ...upstream.in_msg, message_content: { body: await serializeBoc(cellFromBits(
    bits(0x7362d09c, 32) + bits(0x123, 64) + bits(8, 4) + bits(intent.amountRaw, 64)
      + bits(2, 2) + bits(0, 1) + bits(0, 8) + bits(BigInt(`0x${'3'.repeat(64)}`), 256) + '0',
  )) } } };
  client._requestV3 = async (path) => new URLSearchParams(path.split('?')[1]).get('account') === rc
    ? { transactions: [foreignPayer] } : { transactions: [transaction] };
  assert.deepEqual(await client.verifyQuestCardStake(rc, intent, jettonMaster), { verified: false, reason: 'STAKE_PAYER_MISMATCH' });
});

test('prepared stake survives closing the app and TTL, then finalizes through Worker reconciliation', async () => {
  const db = createSqliteD1(MIGRATIONS);
  const walletAddress = '0:' + '4'.repeat(64);
  let proof = { verified: false };
  const engine = new D1QuestCardEngine({
    db,
    requireOnchainVerification: true,
    stakeDepositVerifier: async () => proof,
  });
  const card = await engine.mintCard({ userId: '431', walletAddress, tier: 'T1' }, 100);
  const intent = await engine.createStakeIntent({ userId: '431', walletAddress, roundId: 7, cardIds: [card.cardId] }, 101);
  await engine.prepareStakeSigning({ intentId: intent.intentId, userId: '431', walletAddress }, 102);
  await engine.reconcilePreparedStakes(2000);
  const pending = await db.prepare('SELECT status FROM quest_card_stake_intents WHERE intent_id = ?').bind(intent.intentId).first();
  assert.equal(pending.status, 'PENDING');

  proof = { verified: true, txHash: 'b'.repeat(64) };
  const restarted = new D1QuestCardEngine({ db, requireOnchainVerification: true, stakeDepositVerifier: async () => proof });
  let absenceChecks = 0;
  await restarted.reconcilePreparedStakes(2100, {
    verifyNoPayment: async () => {
      absenceChecks += 1;
      return { state: 'FINAL_NO_PAYMENT', coveredThrough: 2100 };
    },
  });
  assert.equal(absenceChecks, 0, 'a finalized deposit takes priority over the no-payment scan');
  const recovered = await restarted.verifyStakeIntent({ intentId: intent.intentId, userId: '431' }, 2101);
  assert.equal(recovered.alreadyVerified, true);
  assert.equal(recovered.stakeTxHash, proof.txHash);
});

test('expired prepared stake releases cards only after complete no-payment proof', async () => {
  const db = createSqliteD1(MIGRATIONS);
  const walletAddress = '0:' + '5'.repeat(64);
  const engine = new D1QuestCardEngine({
    db,
    requireOnchainVerification: true,
    stakeDepositVerifier: async () => ({ verified: false }),
  });
  const userId = '432';
  const card = await engine.mintCard({ userId, walletAddress, tier: 'T1' }, 100);
  const intent = await engine.createStakeIntent({ userId, walletAddress, roundId: 7, cardIds: [card.cardId] }, 101);
  const preparation = await engine.prepareStakeSigning({ intentId: intent.intentId, userId, walletAddress }, 102);
  const { expiresAt } = preparation;
  const intentStatus = () => db.prepare('SELECT status FROM quest_card_stake_intents WHERE intent_id = ?').bind(intent.intentId).first();
  const cardStatus = () => db.prepare('SELECT status, locked_round_id FROM quest_cards WHERE card_id = ?').bind(card.cardId).first();
  await engine.reconcilePreparedStakes(expiresAt + 31, { verifyNoPayment: async () => ({ state: 'PENDING' }) });
  assert.equal((await intentStatus()).status, 'PENDING');
  assert.deepEqual(await cardStatus(), { status: 'LOCKED_IN_ROUND', locked_round_id: 7 });

  await engine.reconcilePreparedStakes(expiresAt + 62, {
    verifyNoPayment: async (args) => {
      assert.deepEqual(args, { senderAddress: walletAddress, minUtime: 101, expiresAt });
      return { state: 'FINAL_NO_PAYMENT', coveredThrough: expiresAt };
    },
  });
  assert.equal((await intentStatus()).status, 'PENDING');
  await engine.reconcilePreparedStakes(expiresAt + 93, {
    verifyNoPayment: async () => ({ state: 'FINAL_NO_PAYMENT', coveredThrough: expiresAt + 1 }),
  });
  assert.equal((await intentStatus()).status, 'EXPIRED');
  assert.deepEqual(await cardStatus(), { status: 'OWNED', locked_round_id: null });
});

test('admin stake review requires final proof and atomically releases the original card with audit', async () => {
  const db = createSqliteD1(MIGRATIONS);
  const walletAddress = '0:' + '8'.repeat(64);
  let proof = { state: 'PENDING' };
  const engine = new D1QuestCardEngine({ db, requireOnchainVerification: true,
    stakeDepositVerifier: async () => ({ verified: false }), noPaymentVerifier: async () => proof });
  const card = await engine.mintCard({ userId: '433', walletAddress, tier: 'T1' }, 100);
  const intent = await engine.createStakeIntent({ userId: '433', walletAddress, roundId: 7, cardIds: [card.cardId] }, 101);
  const prepared = await engine.prepareStakeSigning({ intentId: intent.intentId, userId: '433', walletAddress }, 102);
  const now = Math.max(prepared.expiresAt, 402) + 86401;
  const write = await issueAdminSession(db, { operatorId: 'stake-operator', scope: 'admin:write', nowSec: now - 1 });
  const route = createApiRouter({ env: { A9_NETWORK: 'testnet' }, identityStore: { db }, questCardEngine: engine,
    stateStore: { getProtocolState: () => ({}), listRounds: () => [], getTiming: () => ({}) } });
  const call = () => route({ method: 'POST', pathname: `/api/admin/cards/stake-intents/${intent.intentId}/resolve-no-payment`,
    headers: { 'x-a9-admin-session': write.token }, body: {}, nowSec: now });
  assert.notEqual((await call()).status, 200);
  assert.equal((await db.prepare('SELECT status FROM quest_cards WHERE card_id = ?').bind(card.cardId).first()).status, 'LOCKED_IN_ROUND');
  proof = { state: 'FINAL_NO_PAYMENT', coveredThrough: now };
  assert.equal((await call()).status, 200);
  assert.equal((await db.prepare('SELECT status FROM quest_cards WHERE card_id = ?').bind(card.cardId).first()).status, 'OWNED');
  assert.equal((await db.prepare('SELECT status FROM quest_card_stake_intents WHERE intent_id = ?').bind(intent.intentId).first()).status, 'EXPIRED');
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM admin_audit_logs WHERE action = 'admin.cards.stake_review.resolve_no_payment'").first()).n, 1);
});

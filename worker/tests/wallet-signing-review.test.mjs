import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewWalletTransaction } from '../src/wallet-signing-review.mjs';
import { buildA9FusionFeeTx, buildV15ClaimTx } from '../../a9-mini-app/js/v15-tx.js';
import { createSqliteD1, FRESH_SCHEMA } from './helpers/test-env.mjs';

test('server review reconstructs payment from the persisted order and fresh wallet state', async () => {
  const db = createSqliteD1(FRESH_SCHEMA);
  const now = Math.floor(Date.now() / 1000);
  const address = '0:' + '1'.repeat(64);
  const recipient = '0:' + '2'.repeat(64);
  const jetton = '0:' + '3'.repeat(64);
  await db.prepare(`INSERT INTO quest_card_paid_intents
    (intent_id,user_id,wallet_key,wallet_address,kind,tier,memo,amount_raw,recipient,created_at,expires_at,card_ids_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind('qpi_a', address, address, address, 'FUSE', 'T1', 'fuse:T1:1', '5000000000', recipient, now, now + 300, '[]').run();
  const wallet = { walletKey: address, walletAddress: address, accountId: address, network: '-3' };
  const env = { A9_NETWORK: 'testnet', A9_CARD_FUSE_ENABLED: '1' };
  const tx = buildA9FusionFeeTx({ userJettonWallet: jetton, userAddress: address, teamWallet: recipient,
    fusionFeeA9Raw: '5000000000', memo: 'fuse:T1:1', queryId: 7n, network: 'testnet', expiresAt: now + 300 });
  let reads = 0;
  const userReader = async (_wallet, opts) => {
    assert.equal(opts.fresh, true);
    reads++;
    return { balanceAvailable: true, jettonWallet: jetton };
  };
  const context = { db, env, wallet, userReader, nowSec: now,
    body: { action: 'card_fuse', refId: 'qpi_a', queryId: '7', transaction: tx } };
  const result = await reviewWalletTransaction(context);
  assert.ok(result.intentId);
  assert.equal(reads, 1);
  const stored = await db.prepare('SELECT wallet_key, action, payload_hash FROM wallet_payment_intents WHERE intent_id = ?').bind(result.intentId).first();
  assert.equal(stored.wallet_key, address);
  assert.equal(stored.action, 'card_fuse');
  assert.match(stored.payload_hash, /^[a-f0-9]{64}$/);
  const altered = { ...context, body: { ...context.body, transaction: structuredClone(tx) } };
  altered.body.transaction.messages[0].amount = '1';
  await assert.rejects(reviewWalletTransaction(altered), /SIGNING_TRANSACTION_MISMATCH/);
});

test('claim targets the ticket derived from the verified wallet and selected round', async () => {
  const db = createSqliteD1(FRESH_SCHEMA);
  const now = Math.floor(Date.now() / 1000);
  const address = '0:' + '1'.repeat(64);
  const ticket = '0:' + '4'.repeat(64);
  const wallet = { walletKey: address, walletAddress: address, accountId: address, network: '-3' };
  const userReader = async () => ({ ticketsAvailable: true, tickets: [{ roundId: 2, ticketAddress: ticket }] });
  const tx = buildV15ClaimTx(ticket, 7n, { network: 'testnet' });
  const context = { db, env: { A9_NETWORK: 'testnet' }, wallet, userReader, nowSec: now,
    body: { action: 'claim', roundId: 2, instantDiscount: false, queryId: '7', transaction: tx } };
  assert.ok((await reviewWalletTransaction(context)).intentId);
  context.body.transaction.messages[0].address = '0:' + '5'.repeat(64);
  await assert.rejects(reviewWalletTransaction(context), /SIGNING_TRANSACTION_MISMATCH/);
});

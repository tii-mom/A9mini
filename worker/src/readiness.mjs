// Liveness only proves the handler is running. Readiness also needs verified, fresh chain data.
export function buildReadiness({ env, ps, dbOk, dbBound, heartbeats = [], pendingOrders = false, chainError = false, nowSec }) {
  const network = String(env.A9_NETWORK || '').toLowerCase();
  const protocolVersion = String(env.A9_PROTOCOL_VERSION || 'v17').toLowerCase();
  const funds = ['PRESALE_OPEN','CHEST_OPEN_ENABLED','CARD_MARKET_ENABLED','CARD_FUSE_ENABLED','CARD_OFFICIAL_CAP_ENABLED','CARD_STAKE_ENABLED']
    .some((key) => env[`A9_${key}`] === '1');
  const phase = funds || pendingOrders ? 'funds' : 'readonly';
  const required = phase === 'funds';
  const configuredAge = Number(env.A9_RUNNER_HEARTBEAT_MAX_STALE_SEC || 120);
  const maxAgeSec = Number.isFinite(configuredAge) ? Math.min(180, Math.max(30, configuredAge)) : 120;
  const heartbeatOk = heartbeats.some((r) => r.role === 'payout_daemon' && r.network === network
    && r.meta?.status === 'ok' && r.meta.executeLive !== false && Number(r.lastSeenAt) > 0
    && nowSec >= Number(r.lastSeenAt) && nowSec - Number(r.lastSeenAt) <= maxAgeSec);
  const syncedAt = Number(ps?.syncedAt);
  const ageSec = syncedAt > 0 ? (nowSec * 1000 - syncedAt) / 1000 : null;
  const chainOk = ps?.dataAvailable === true && Number.isSafeInteger(ps.currentRoundId) && ps.currentRoundId >= 0
    && ageSec !== null && ageSec >= -5 && ageSec <= 60 && !chainError;
  const reasons = [];
  if (!['mainnet','testnet'].includes(network)) reasons.push('NETWORK_UNCONFIGURED');
  if (protocolVersion !== 'v17') reasons.push('PROTOCOL_MISMATCH');
  if (!dbBound || !dbOk) reasons.push('DATABASE_UNAVAILABLE');
  if (!chainOk) reasons.push('CHAIN_UNAVAILABLE');
  if (required && !heartbeatOk) reasons.push('RUNNER_UNAVAILABLE');
  if (required && env.A9_REQUIRE_RUNNER_HEARTBEAT !== '1') reasons.push('HEARTBEAT_GUARD_DISABLED');
  return { alive: true, ready: reasons.length === 0, network, protocolVersion, phase, reasons,
    chain: { dataAvailable: Boolean(chainOk), state: chainOk ? (ps.currentRoundId === 0 ? 'NO_ROUND' : 'AVAILABLE') : 'UNAVAILABLE',
      syncedAt: syncedAt > 0 ? syncedAt : null, ageSec },
    runner: { required, status: heartbeatOk ? 'READY' : required ? 'UNAVAILABLE' : 'NOT_REQUIRED', maxAgeSec } };
}

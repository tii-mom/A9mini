// Short processing leases reuse migration 0028. Completed delivery receipts live in their original tables.
const memoryLeases = new Map();

export async function acquireDeliveryLease(db, key, nowSec, ttlSec = 120) {
  const owner = crypto.randomUUID(), until = nowSec + ttlSec;
  if (db) {
    const result = await db.prepare(`INSERT INTO runner_leases(lease_key,owner_id,lease_until,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(lease_key) DO UPDATE SET owner_id=excluded.owner_id,lease_until=excluded.lease_until,updated_at=excluded.updated_at
      WHERE runner_leases.lease_until <= ?`).bind(key, owner, until, nowSec, nowSec).run();
    if (Number(result?.meta?.changes ?? result?.changes ?? 0) !== 1) return null;
  } else {
    if ((memoryLeases.get(key)?.until || 0) > nowSec) return null;
    memoryLeases.set(key, { owner, until });
  }
  return { key, owner };
}

export async function releaseDeliveryLease(db, lease) {
  if (!lease) return;
  if (db) await db.prepare('DELETE FROM runner_leases WHERE lease_key=? AND owner_id=?').bind(lease.key, lease.owner).run();
  else if (memoryLeases.get(lease.key)?.owner === lease.owner) memoryLeases.delete(lease.key);
}

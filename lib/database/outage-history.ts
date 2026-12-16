// Outage history for ML / analytics: one row per (district_id, feeder, start_time).
// New outages are inserted; a later sighting of the same outage only fills in or
// updates its restoration_time / reason (DHBVN often publishes the ETA late).

import { sql } from 'drizzle-orm';
import type { DHBVNData } from '../dhbvn-api';
import { db } from './db';
import { outageHistory } from './schema';

type HistoryRow = typeof outageHistory.$inferInsert;

/** Newest non-blank value wins; a blank never erases a known one. */
const merged = (col: string) => `coalesce(nullif(excluded.${col}, ''), outage_history.${col})`;

/**
 * Save a batch of raw outage rows to the history table in one statement.
 *
 * Rows that share a key are merged first: Postgres rejects an ON CONFLICT DO
 * UPDATE that touches the same row twice, and one outage often arrives as
 * several rows (one per area).
 *
 * Returns how many rows were inserted or changed (unchanged repeats excluded).
 * Throws on a database error; the caller decides whether that matters.
 */
export async function saveOutageBatch(
  districtId: number,
  rows: DHBVNData[]
): Promise<number> {
  if (rows.length === 0) return 0;
  if (!db) return 0;

  const byKey = new Map<string, HistoryRow>();
  for (const row of rows) {
    const key = `${row.feeder}\u0000${row.start_time}`;
    const prev = byKey.get(key);
    byKey.set(key, {
      districtId,
      feeder: row.feeder,
      startTime: row.start_time,
      restorationTime: row.restoration_time || prev?.restorationTime || '',
      reason: row.reason || prev?.reason || '',
    });
  }

  const saved = await db.insert(outageHistory)
    .values([...byKey.values()])
    .onConflictDoUpdate({
      target: [outageHistory.districtId, outageHistory.feeder, outageHistory.startTime],
      set: {
        restorationTime: sql.raw(merged('restoration_time')),
        reason: sql.raw(merged('reason')),
      },
      setWhere: sql.raw(
        `${merged('restoration_time')} <> outage_history.restoration_time`
        + ` or ${merged('reason')} <> outage_history.reason`,
      ),
    })
    .returning({ id: outageHistory.id });

  return saved.length;
}

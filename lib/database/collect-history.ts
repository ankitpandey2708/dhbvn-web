// Shared history collection — fetches raw rows for one or all districts
// and saves them to the outage_history table. Used by both the cron endpoint
// and the live API route (when a real user triggers a fetch).

import { fetchAllDHBVNRawRows } from '@/lib/dhbvn-api';
import { saveOutageBatch } from '@/lib/database/outage-history';
import { DISTRICTS } from '@/lib/district';

interface CollectionResult {
  districtId: number;
  districtName: string;
  rowsFetched: number;
  rowsInserted: number;
  error?: string;
}

/**
 * Fetch raw outage rows from DHBVN for a single district and save to history.
 * Returns how many rows were fetched and how many were newly inserted.
 * Never throws — errors are returned in the result object.
 */
async function collectDistrictHistory(
  districtId: number,
  districtName?: string,
  prefetchedRows?: Awaited<ReturnType<typeof fetchAllDHBVNRawRows>>,
): Promise<CollectionResult> {
  const name = districtName ?? `district-${districtId}`;
  let rowsFetched = 0;
  try {
    const rows = prefetchedRows ?? await fetchAllDHBVNRawRows(String(districtId));
    rowsFetched = rows.length;
    const inserted = await saveOutageBatch(districtId, rows);
    return { districtId, districtName: name, rowsFetched, rowsInserted: inserted };
  } catch (error) {
    // DHBVN or Postgres failure. Reported in the result so the cron fails;
    // logged because the live path ignores the result.
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`History collection failed for ${name}:`, msg);
    return { districtId, districtName: name, rowsFetched, rowsInserted: 0, error: msg };
  }
}

/**
 * Fetch raw outage rows from DHBVN for ALL 12 districts and save to history.
 * Districts are processed in small sequential batches instead of all 12 at
 * once, so CPU-heavy XML parsing doesn't all land in the same milliseconds
 * (Fluid Active CPU bills CPU-seconds; flat spikes are what gets throttled).
 * Never throws — individual district errors are captured per result.
 */
const CONCURRENCY = 3;

export async function collectAllDistrictsHistory(): Promise<CollectionResult[]> {
  const results: CollectionResult[] = [];

  for (let i = 0; i < DISTRICTS.length; i += CONCURRENCY) {
    const batch = DISTRICTS.slice(i, i + CONCURRENCY);
    const batchResults = await Promise.allSettled(
      batch.map(d => collectDistrictHistory(d.id, d.name)),
    );

    results.push(
      ...batchResults.map((r, j) => {
        if (r.status === 'fulfilled') return r.value;
        const d = batch[j];
        return {
          districtId: d.id,
          districtName: d.name,
          rowsFetched: 0,
          rowsInserted: 0,
          error: r.reason instanceof Error ? r.reason.message : String(r.reason),
        };
      }),
    );
  }

  return results;
}

/** Run summary shared by the cron endpoint and the GitHub Actions script. */
export function summarizeCollection(results: CollectionResult[]) {
  const failures = results.filter(r => r.error);
  return {
    success: failures.length === 0,
    timestamp: new Date().toISOString(),
    summary: {
      districts: results.length,
      rowsFetched: results.reduce((s, r) => s + r.rowsFetched, 0),
      rowsInserted: results.reduce((s, r) => s + r.rowsInserted, 0),
      errors: failures.length,
    },
    failures,
  };
}

// ── In-memory throttle for user-request-driven collection ──
// The cron path keeps history fresh every interval; a save on EVERY user
// poll is almost always redundant. This per-instance map skips a save if the
// same district was collected recently on this instance. It is best-effort
// (resets on cold start, isn't shared across instances) — the unique index on
// (district_id, feeder, start_time) makes any overlap harmless.
const lastCollectAt = new Map<number, number>();
const COLLECT_THROTTLE_MS = 10 * 60 * 1000; // 10 minutes

/**
 * Like collectDistrictHistory(), but skips the DB save if this instance
 * already collected that district within COLLECT_THROTTLE_MS. The cron
 * still collects every district on its own schedule, so no real gaps are introduced.
 */
export async function collectDistrictHistoryThrottled(
  districtId: number,
  districtName?: string,
  prefetchedRows?: Awaited<ReturnType<typeof fetchAllDHBVNRawRows>>,
): Promise<CollectionResult | undefined> {
  const now = Date.now();
  if (now - (lastCollectAt.get(districtId) ?? 0) < COLLECT_THROTTLE_MS) {
    return undefined; // skipped — nothing collected
  }
  // Reserve the slot before awaiting so concurrent polls don't double-save.
  lastCollectAt.set(districtId, now);
  return collectDistrictHistory(districtId, districtName, prefetchedRows);
}

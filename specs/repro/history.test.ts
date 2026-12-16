// Replays history.qnt's dbHasNewestSaved violation (seed 0x19e) against the real
// collection code, plus the DB-failure-is-reported-as-success finding.
// Run: npx tsx --test specs/repro/history.test.ts
import { repo } from './stub-hooks.ts';
import { test, before, mock } from 'node:test';
import assert from 'node:assert/strict';

/* eslint-disable @typescript-eslint/no-explicit-any */
process.env.POSTGRES_URL = 'postgres://fake'; // makes lib/database/db.ts build the (fake) drizzle db

// Simulated clock so the 60 s raw-rows cache and 10-min throttle can be stepped past.
let clock = Date.parse('2026-12-16T05:00:00Z');
mock.method(Date, 'now', () => clock);
const advance = (ms: number) => (clock += ms);

// DHBVN returns one outage row; tests change its ETA / start time between runs.
let upstreamRow = { start: '16-Dec-2026 10:00:00', eta: '' };
globalThis.fetch = (async () =>
  new Response(JSON.stringify({
    RESULT: { RESULTS: [{ Rowset: [{
      FEEDER: ['11KV SECTOR 9'], AREA: ['Sector 9'], START_TIME: [upstreamRow.start],
      EXPECTED_RESTORATION_TIME: [upstreamRow.eta], ADDRESS: ['Maintenance'],
    }] }] },
  }), { status: 200 })) as typeof fetch;

let lib: any;
let fakeDb: any;
before(async () => {
  lib = await import(repo('lib/database/collect-history.ts'));
  const { fetchAllDHBVNRawRows } = (await import(repo('lib/dhbvn-api.ts'))) as any;
  lib.fetchAllDHBVNRawRows = fetchAllDHBVNRawRows;
  fakeDb = (globalThis as any).__fakeDb;
});

const storedFor = (districtId: number) =>
  fakeDb.rows('outage_history').filter((r: any) => r.districtId === districtId);

test('a later ETA for the same outage reaches the history table (dbHasNewestSaved)', async () => {
  // 1. Live user request: DHBVN has the outage with no ETA yet (the common case since Dec 2026).
  upstreamRow = { start: '16-Dec-2026 10:00:00', eta: '' };
  const firstRows = await lib.fetchAllDHBVNRawRows('3');
  const live = await lib.collectDistrictHistoryThrottled(3, 'Hisar', firstRows);
  assert.equal(live.rowsInserted, 1);

  // 2. 15 min later DHBVN publishes the ETA for the SAME (feeder, start_time); cron collects it.
  advance(15 * 60 * 1000);
  upstreamRow = { start: '16-Dec-2026 10:00:00', eta: '16-Dec-2026 14:00:00' };
  const results = await lib.collectAllDistrictsHistory();
  const hisar = results.find((r: any) => r.districtId === 3);
  const stored = storedFor(3);
  console.log(`  cron for district 3: fetched=${hisar.rowsFetched} inserted=${hisar.rowsInserted} error=${hisar.error ?? 'none'}`);
  console.log(`  stored restoration_time: ${JSON.stringify(stored.map((r: any) => r.restorationTime))}`);

  assert.equal(hisar.error, undefined, 'cron run succeeded');
  assert.equal(stored.length, 1);
  assert.equal(stored[0].restorationTime, '16-Dec-2026 14:00:00',
    'history should keep the newest restoration_time DHBVN published, not the first-seen blank');
});

test('a Postgres outage during the cron run is reported as a failure', async () => {
  advance(20 * 60 * 1000); // past the 60 s raw-rows cache
  upstreamRow = { start: '16-Dec-2026 16:30:00', eta: '' }; // a NEW outage: must be inserted
  const before = fakeDb.rows('outage_history').length;
  fakeDb.failAll = true;
  const errors = mock.method(console, 'error', () => {}); // saveOutageBatch logs + swallows each failure
  try {
    const summary = lib.summarizeCollection(await lib.collectAllDistrictsHistory());
    const after = fakeDb.rows('outage_history').length;
    console.log(`  rows saved: ${after - before}; insert errors logged+swallowed: ${errors.mock.callCount()}; summary: ${JSON.stringify({ success: summary.success, ...summary.summary })}`);
    assert.equal(after - before, 0, 'precondition: nothing was saved');
    // scripts/collect-history.ts:19-22 exits 1 only when `failures` is non-empty.
    assert.equal(summary.success, false, 'a run that saved nothing because the DB was down must not report success');
  } finally {
    fakeDb.failAll = false;
    errors.mock.restore();
  }
});

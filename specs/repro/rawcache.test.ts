// Replays the two rawcache.qnt violations against the real code:
//   singleFetchPerDistrict (seed 0x7, 3 steps) and boundedWait (seed 0x7).
// Run: npx tsx --test specs/repro/rawcache.test.ts
import { repo } from './stub-hooks.ts';
import { test, before } from 'node:test';
import assert from 'node:assert/strict';

type FetchArgs = { url: string; init: RequestInit };
const calls: FetchArgs[] = [];
let respond: (args: FetchArgs) => Promise<Response> = async () => {
  throw new Error('no fetch behaviour set');
};
globalThis.fetch = ((url: string, init: RequestInit) => {
  const args = { url: String(url), init };
  calls.push(args);
  return respond(args);
}) as typeof fetch;

const emptyUpstream = () =>
  new Response(JSON.stringify({ RESULT: { RESULTS: [{ Rowset: [] }] } }), { status: 200 });

/** District value sent to DHBVN, decoded from the base64 XML payload. */
function upstreamDistrict(init: RequestInit): string {
  const xml = Buffer.from(JSON.parse(String(init.body)).inputxml, 'base64').toString();
  return /Parent Control_Id="130402" Value="([^"]*)"/.exec(xml)![1];
}

/* eslint-disable @typescript-eslint/no-explicit-any */
let handleDhbvnGet: (req: Request, f: 'json' | 'md') => Promise<Response>;
let fetchAllDHBVNRawRows: (district: string) => Promise<unknown[]>;
before(async () => {
  ({ handleDhbvnGet } = (await import(repo('lib/dhbvn-route.ts'))) as any);
  ({ fetchAllDHBVNRawRows } = (await import(repo('lib/dhbvn-api.ts'))) as any);
});

test('alias query strings for one district share one upstream fetch (singleFetchPerDistrict)', async () => {
  calls.length = 0;
  let release!: () => void;
  const gate = new Promise<void>(r => (release = r));
  respond = async () => {
    await gate; // keep both requests in flight at the same time
    return emptyUpstream();
  };

  const a = handleDhbvnGet(new Request('https://dhbvn.vercel.app/api/dhbvn?district=10'), 'json');
  const b = handleDhbvnGet(new Request('https://dhbvn.vercel.app/api/dhbvn?district=010'), 'json');
  await new Promise(r => setTimeout(r, 20));
  release();
  const [ra, rb] = await Promise.all([a, b]);

  // "010" is district 10: it is redirected to the canonical URL instead of
  // being served (and fetched) under its own cache key.
  assert.equal(ra.status, 200);
  assert.equal(rb.status, 308, '"010" is redirected, not served');
  assert.equal(new URL(rb.headers.get('Location')!).search, '?district=10');
  console.log(`  upstream POSTs: ${calls.length}; district values sent: ${calls.map(c => JSON.stringify(upstreamDistrict(c.init))).join(', ')}`);

  assert.equal(calls.length, 1, 'in-flight dedupe should cover every spelling of district 10');
  assert.deepEqual(calls.map(c => upstreamDistrict(c.init)), ['10'], 'DHBVN should only ever receive the canonical id');
});

test('a hung DHBVN request is bounded and does not stall every caller (boundedWait)', async (t) => {
  calls.length = 0;
  // DHBVN accepts the connection and never answers; like real fetch, the
  // request rejects only when its signal aborts.
  respond = ({ init }) => new Promise<Response>((_, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal!.reason));
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const first = fetchAllDHBVNRawRows('5');
  const joined = fetchAllDHBVNRawRows('5'); // a second user's poll joins the same promise
  assert.equal(calls.length, 1, 'dedupe: one upstream request');
  assert.ok(calls[0].init.signal, 'upstream fetch should carry an AbortSignal');

  t.mock.timers.tick(10_000); // the DHBVN timeout
  const results = await Promise.allSettled([first, joined]);
  console.log(`  callers after the 10s timeout: ${results.map(r => r.status).join(', ')}`);
  assert.deepEqual(results.map(r => r.status), ['rejected', 'rejected'], 'callers are released by the timeout');
  assert.match(String((results[0] as PromiseRejectedResult).reason), /timed out/);

  // The failed entry was dropped, so the next caller starts a fresh request.
  respond = async () => emptyUpstream();
  await fetchAllDHBVNRawRows('5');
  assert.equal(calls.length, 2, 'next caller retries after a timeout');
});

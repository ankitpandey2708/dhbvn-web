> **Status (2026-12-16):** F1–F5 are fixed on branch `fix/quint-findings`, and all five `specs/repro` tests now pass.
> The `.qnt` models still describe the **pre-fix** code, which is how they found the violations.
> Update each model to the fixed behaviour before relying on it for new changes.

# Quint design-bug hunt — dhbvn-web

Date: 2026-12-16 · Quint 0.35.0 (rust simulator backend) · Node v26.13.0 · tsx 4.23.16 (via npx)

**Bottom line:** 5 real defects, each reproduced by a failing test against the unmodified repo code. 2 more violations are accepted tradeoffs that the code comments document. No source files were changed; everything is under `specs/` and nothing is committed.

> "No violation found" from `quint run` comes from random sampling (≤ 20 000 traces per run). It is **not** a proof.
> Java is not installed, so `quint verify` (Apalache, bounded exhaustive) was **not run**. Every result below is **simulated only**.

## Phase 1: Target ranking

| # | Candidate | Why ordering/timing matters | Likelihood × Impact | Picked |
|---|---|---|---|---|
| 1 | Raw-rows cache + in-flight dedupe (`lib/dhbvn-api.ts:62-162`, `lib/dhbvn-route.ts`) | Module state shared by concurrent requests on a Fluid instance; TTL; promise sharing; failures; cache key comes from user input | High × High: every live request, and the CPU budget that already got the project paused once | ✅ |
| 2 | History collection: cron + live writers, per-instance throttle, `ON CONFLICT DO NOTHING` | Two writer kinds; throttle reserves its slot before await; async saves complete in any order; DB failures | Med-High × Medium: the history data is the product for analytics | ✅ |
| 3 | Client district switching: `useKeyedState` + optimistic pick + `useRemoteData` | Picks, polls, retries and out-of-order responses interleave; keyed resets | Medium × Medium: wrong district's data or filters on screen | ✅ |
| 4 | Telegram subscriber flow (`lib/telegram/handler.ts`) | Reads the row, then writes it (`getSubscription` → `unsubscribe`/`upsert`) | Low × Low-Med: needs concurrent webhook deliveries for one chat | skipped |
| 5 | GitHub Actions `concurrency: cancel-in-progress` | A cancelled run always starves the last batches | Low × Low: runs take seconds and don't overlap | skipped |
| — | `HistoryTable` query reducer, BrowseTab disclosure, PDF export | Synchronous reducers / UI | Ordinary unit tests fit better | skipped |

---

## Target 1: Raw-rows cache + in-flight dedupe — `specs/rawcache.qnt`

### Ground truth (from the code)
- **State:** `rawRowsCache: Map<string,{at,rows}>` (`dhbvn-api.ts:67`), `inFlightFetches: Map<string,Promise>` (`:136`), TTL 60 s (`:68`). The key is `String(district)` (`:139`), and `district` is the **raw query-string value** (`dhbvn-route.ts:39`, `:58`).
- **Events:**
  - Request arrives (`dhbvn-route.ts:34-58`).
  - Cache hit (`dhbvn-api.ts:140-143`).
  - Caller joins the in-flight promise (`:145-146`).
  - Upstream POST starts (`:148`, `:87-93`). It has **no signal and no timeout**.
  - POST resolves: cache set with `at = Date.now()` at *completion*, entry deleted (`:149-153`).
  - POST rejects: entry deleted, error rethrown to every joined caller (`:154-159`).
- **Guards:** validation is `Number.isInteger(Number(district)) && findDistrict(districtId)` (`dhbvn-route.ts:49-50`). `findDistrict` also trims (`district.ts:28`).
- **Environment:** time passing, DHBVN success/failure/hang, data changes, number of concurrent callers.
- **Intended rules:** "in-flight dedupe across concurrent callers" (`dhbvn-api.ts:134`). "Unknown query params are redirected to the canonical URL, so cache-busting strings … can't force the expensive path" (`dhbvn-route.ts:10-11`).

### Abstractions (and what they could hide)
- **One instance.** Hides cross-instance thundering herd, which is accepted by design.
- **One district (10) reachable as `"10"` and `"010"`.** Other spellings (`"1e1"`, `" 10"`, `"10.0"`, `"+10"`) behave the same way.
- **Tick = 20 s, TTL = 3 ticks, MAX_WAIT = 3 ticks.**
- **The fetch snapshots data at completion.** Hides data that was already old on arrival: the cache's `at` is completion time, so real age can reach TTL + fetch time. Not checked.
- **XML parsing and filtering dropped.**

### Properties
| Name | Kind | Result |
|---|---|---|
| `singleFetchPerDistrict` | safety | **VIOLATED** (seed `0x7`, 3 steps) → Finding F1 |
| `boundedWait` | safety (liveness bound) | **VIOLATED** (seed `0x7`) → Finding F2 |
| `cacheHitWithinTtl` | safety | held: 3 × 20 000 traces |
| `dedupePerKey` | safety | held: 3 × 20 000 traces |

- **Witnesses** (seed 1, 5000 × 30 steps): `wTwoShareFetch` 61%, `wCacheHit` 76%, `wCacheExpired` 83%, `wFetchFailed` 86%, `wLongWait` 79%, `wBothKeysCached` 57%.
- **Tests:** `dedupeTest`, `ttlTest`, `errorNotCachedTest`, `aliasBypassTest`. All pass.
- **Mutations** (copy deleted afterwards):
  - TTL guard `<` → `<=`: `cacheHitWithinTtl` violated (seed `0x41b`).
  - In-flight join removed: `dedupePerKey` violated (seed `0x1`).

### Commands
```
quint typecheck specs/rawcache.qnt
quint test specs/rawcache.qnt
quint run specs/rawcache.qnt --witnesses wTwoShareFetch wCacheHit wCacheExpired wFetchFailed wLongWait wBothKeysCached --max-steps 30 --max-samples 5000 --seed 1
quint run specs/rawcache.qnt --invariants cacheHitWithinTtl dedupePerKey --max-steps 50  --max-samples 20000 --seed 7      # ok
quint run specs/rawcache.qnt --invariants cacheHitWithinTtl dedupePerKey --max-steps 100 --max-samples 20000 --seed 1234   # ok
quint run specs/rawcache.qnt --invariants cacheHitWithinTtl dedupePerKey --max-steps 100 --max-samples 20000 --seed 98765  # ok
quint run specs/rawcache.qnt --invariants singleFetchPerDistrict --max-steps 50 --max-samples 20000 --seed 7   # violation, seed 0x7
quint run specs/rawcache.qnt --invariants boundedWait            --max-steps 50 --max-samples 20000 --seed 7   # violation, seed 0x7
```

---

## Target 2: History collection — `specs/history.qnt`

### Ground truth
- **State:**
  - `lastCollectAt: Map<districtId, ms>` per instance (`collect-history.ts:96`).
  - `COLLECT_THROTTLE_MS` = 10 min (`:97`).
  - The `outage_history` row per `(district_id, feeder, start_time)` (`schema.ts:47-48`).
- **Events:**
  - Live path: `dhbvn-route.ts:63` → throttle check (`collect-history.ts:110`) → **reserve slot before await** (`:114`) → `saveOutageBatch` with prefetched rows.
  - Cron path: `collectAllDistrictsHistory` (`:47-72`), batches of 3.
  - Store: `INSERT … ON CONFLICT DO NOTHING RETURNING` (`outage-history.ts:25-36`). Any DB error is **caught, logged, returns 0** (`:39-42`).
  - Cold start wipes `lastCollectAt`.
- **Environment:** DHBVN changing a row's ETA, async save completion order, DB outages, instance restarts, cron lag.
- **Intended rules:**
  - "Unique index dedupes" (CLAUDE.md).
  - "Reserve the slot before awaiting so concurrent polls don't double-save" (`:113`).
  - "best-effort … cron keeps history fresh" (`:91-95`).
  - The cron script exits 1 when there are failures (`scripts/collect-history.ts:19-22`).

### Abstractions
- **One dedup key.** Hides interactions between keys inside one INSERT.
- **`restoration_time` is a version number** (0 = blank). `reason` has the same first-write-wins fate.
- **Live snapshots are current.** Hides ≤ 60 s of raw-cache staleness.
- **Tick = 5 min, throttle = 2 ticks, cron fires at arbitrary times.**
- **2 instances.**

### Properties
| Name | Result |
|---|---|
| `dbHasNewestSaved` (no lost update) | **VIOLATED** (seed `0x19e`) → Finding F3 |
| `skipJustified` | **VIOLATED** (seed `0x3e07`) → accepted behaviour A1 |
| `liveThrottle` | held: 2 × 20 000 traces, 100 steps |
| `dbWellFormed` | held: 2 × 20 000 traces, 100 steps |

- **Witnesses** (seed 1, 5000 × 30): `wWritersOverlap` 94%, `wThrottleSkip` 99%, `wUpstreamNewerThanDb` 66%, `wDbDownWithPending` 99%, `wTwoLiveSavesSameInstance` 33%.
- **Tests:** `liveSaveThenThrottleTest`, `cronLiveOverlapDedupTest`, `etaUpdateIsDroppedTest`. All pass.
- **Mutation:** throttle guard disabled → `liveThrottle` violated (seed `0x1`).

### Commands
```
quint typecheck specs/history.qnt && quint test specs/history.qnt
quint run specs/history.qnt --witnesses wWritersOverlap wThrottleSkip wUpstreamNewerThanDb wDbDownWithPending wTwoLiveSavesSameInstance --max-steps 30 --max-samples 5000 --seed 1
quint run specs/history.qnt --invariants liveThrottle dbWellFormed --max-steps 100 --max-samples 20000 --seed 7        # ok
quint run specs/history.qnt --invariants liveThrottle dbWellFormed --max-steps 100 --max-samples 20000 --seed 424242   # ok
quint run specs/history.qnt --invariants dbHasNewestSaved --max-steps 50 --max-samples 20000 --seed 7   # violation, seed 0x19e
quint run specs/history.qnt --invariants skipJustified    --max-steps 50 --max-samples 20000 --seed 7   # violation, seed 0x3e07
```

---

## Target 3: Client district switching — `specs/client.qnt`

### Ground truth
- **State:**
  - `pickedDistrict` = `useKeyedState(initialDistrictId, null)` (`OutageDashboard.tsx:69`).
  - `selectedDistrict = picked ?? initial` (`:70`).
  - `urgencyFilter` = `useKeyedState(selectedDistrict, null)` (`:80`).
  - `statsExpanded` = same pattern (`MobileStatusBar.tsx:50`).
  - `useRemoteData` internals `{key, dataKey, data, error, inFlight}` (`use-remote-data.ts:37-44`).
- **`useKeyedState` (`use-keyed-state.ts:12-24`)** stores `{key, value}`. On a key mismatch it *derives* `initial` but **never overwrites the stored pair**.
- **Events:**
  - Pick (`OutageDashboard.tsx:72-75`).
  - Filter toggle.
  - Poll/retry: `attempt+1` (`use-remote-data.ts:117`, `:127`).
  - Effect cleanup aborts the old request; `start` is dispatched (`:95-109`).
  - Responses: the `aborted` check (`:101`, `:104`) and the reducer key guard (`:56`, `:59`).
- **Environment:** response order and success, user pick and filter timing.
- **Intended rules:**
  - "switching district clears them in the same render" (`OutageDashboard.tsx:79`).
  - "resets to `initial` whenever `key` changes" (`use-keyed-state.ts:6`).
  - "Out-of-order responses are impossible" (`use-remote-data.ts:22-23`).

### Abstractions
- **Route fixed for the life of the mount.** A committed navigation is assumed to remount the page. Next.js keys page segments by param, but this was **not verified** because `node_modules` is absent.
  - Hides: anything that needs state to survive a route change (e.g. browser Back), and how Next.js handles two overlapping `router.push` calls.
- **Districts {A, B}; filter values {null, "major"}.**
- **Render + effect are atomic.** `project()` already covers the render before the effect runs.
- **Poll and retry merged; visibility gating dropped.**

### Properties
| Name | Result |
|---|---|
| `filterResetOnSwitch` | **VIOLATED** (seed `0x170`) → Finding F5 |
| `boardMatchesSelected` | held: 2 × 20 000 traces, 100 steps |
| `noStaleDispatch` | held: 2 × 20 000 traces, 100 steps |
| `fetchTracksSelected` | held: 2 × 20 000 traces, 100 steps |

- **Witnesses** (seed 1, 5000 × 30): `wSwitchedBack` 90%, `wFilterSet` 98%, `wAbortedSettles` 99.96%, `wErrorShown` 71%, `wReady` 36%.
- **Tests:** `pickShowsImmediatelyTest`, `filterClearedOnFirstSwitchTest`, `staleResponseIgnoredTest`. All pass.
- **Mutations:**
  - `aborted` guard removed → `noStaleDispatch` violated (seed `0x1`).
  - `project()` without the `sameKey` check → `boardMatchesSelected` violated (seed `0x289`).

### Commands
```
quint typecheck specs/client.qnt && quint test specs/client.qnt
quint run specs/client.qnt --witnesses wSwitchedBack wFilterSet wAbortedSettles wErrorShown wReady --max-steps 30 --max-samples 5000 --seed 1
quint run specs/client.qnt --invariants boardMatchesSelected noStaleDispatch fetchTracksSelected --max-steps 100 --max-samples 20000 --seed 7      # ok
quint run specs/client.qnt --invariants boardMatchesSelected noStaleDispatch fetchTracksSelected --max-steps 100 --max-samples 20000 --seed 31337  # ok
quint run specs/client.qnt --invariants filterResetOnSwitch --max-steps 50 --max-samples 20000 --seed 7   # violation, seed 0x170
```

---

## Findings

### How the repro tests run
- **Command:** `npx tsx --test specs/repro/<file>.test.ts`.
- **What is stubbed:** `node_modules` is not installed, so `specs/repro/stub-hooks.ts` uses `module.registerHooks` to send **third-party imports only** to small stand-ins in `specs/repro/stubs/`:
  - `fast-xml-parser`: `parse` is `JSON.parse` of a pre-shaped payload.
  - `next/server`
  - drizzle / `@vercel/postgres`: an in-memory table that enforces the real unique index and `ON CONFLICT DO NOTHING`.
  - `clsx`
  - a one-component `useState` runtime standing in for React.
- **What is real:** every repo module under test is imported and run unchanged.
- **Status:** all 5 tests currently **fail**, which is the intended reproduction.

### F1 — Medium: district aliases bypass dedupe, the instance cache and the CDN cache, and send a non-canonical ID to DHBVN
- **Sequence:**
  1. A user (or bot) requests `/api/dhbvn?district=10` while someone requests `/api/dhbvn?district=010`.
  2. Both pass validation (`Number("010") === 10`).
  3. Each uses its raw string as the cache/in-flight key, so two DHBVN POSTs and two XML parses run.
  4. The second POST carries `Value="010"`.
  5. Both get `s-maxage=300` under distinct CDN keys.

  An unlimited set of spellings (`0010`, `1e1`, `+10`, `%2010`…) turns this into exactly the cache-busting that `dhbvn-route.ts:10-11` says is prevented. What DHBVN returns for `"010"` is unknown. If it returns an empty rowset, a "no outages" answer would be CDN-cached for 5 minutes.
- **Code:** `lib/dhbvn-route.ts:39`, `:49-50`, `:58`; `lib/dhbvn-api.ts:139`, `:145-148`, `:48`; `lib/district.ts:28-30`.
- **Test:** `specs/repro/rawcache.test.ts` → "alias query strings…"
  ```
  upstream POSTs: 2; district values sent: "10", "010"
  ✖ AssertionError: in-flight dedupe should cover every spelling of district 10   2 !== 1
  ```
- **Fix (not applied):** in `handleDhbvnGet`, if `district !== String(districtId)`, 308-redirect to `?district=${districtId}`, like the existing unknown-param canonicalisation. Then pass `String(districtId)` to `fetchAllDHBVNRawRows`.

### F2 — Medium: no timeout on the DHBVN POST, and in-flight dedupe makes every caller of that district wait on one hung request
- **Sequence:**
  1. DHBVN accepts the connection but stalls.
  2. The first request's POST has no `signal` (`dhbvn-api.ts:87-93`).
  3. Every later request for that district on the instance joins the same promise (`:145-146`).
  4. Nothing is cached (`:150` never runs), so new arrivals keep joining.
  5. All of them hang until undici's default header/body timeouts (300 s by default) or the function's max duration kills the invocation. That burns function time on the plan that was paused for CPU overuse, and users see timeouts instead of a fast 500 that the client's `refreshError` banner could handle.
- **Test:** `specs/repro/rawcache.test.ts` → "a hung DHBVN request…"
  ```
  fetch init.signal: undefined; callers after 300ms: still pending, still pending
  ✖ AssertionError: upstream fetch should carry an AbortSignal / timeout
  ```
- **Fix (not applied):** `signal: AbortSignal.timeout(10_000)` (or similar) on the fetch. The existing `.catch` already drops the in-flight entry, so the next caller retries.

### F3 — Medium: history keeps the first-seen `restoration_time`/`reason` forever; later ETAs are dropped
- **Sequence:**
  1. An outage first appears with a blank ETA. Per CLAUDE.md this has been the norm since about Dec 6.
  2. The live path or cron inserts `(district, feeder, start_time, restoration_time='')`.
  3. DHBVN later publishes `16-Dec-2026 14:00:00` for the same `(feeder, start_time)`.
  4. Every later cron or live save hits the unique index and does nothing (`ON CONFLICT DO NOTHING`).
  5. The ETA never reaches `outage_history`, the table described as feeding "ML / analytics" (`schema.ts:35`), and `rowsInserted=0` reports it as a duplicate.

  Which value wins depends only on which writer saw the row first. The model found this as a lost update on the first violating trace.
- **Code:** `lib/database/outage-history.ts:25-36`, `lib/database/schema.ts:47-48`, `lib/database/collect-history.ts:30`.
- **Test:** `specs/repro/history.test.ts` → "a later ETA…"
  ```
  cron for district 3: fetched=1 inserted=0 error=none
  stored restoration_time: [""]
  ✖ AssertionError: history should keep the newest restoration_time …   + ''  - '16-Dec-2026 14:00:00'
  ```
- **Triage note:** this is "append-only" taken literally. No doc says keeping the *first* ETA is intended, so it is reported as a design bug for the owner to confirm.
- **Fix (not applied):** `onConflictDoUpdate({ target: [districtId, feeder, startTime], set: { restorationTime: sql\`excluded.restoration_time\`, reason: sql\`excluded.reason\` }, where: sql\`outage_history.restoration_time IS DISTINCT FROM excluded.restoration_time\` })`. Rows must be de-duplicated by key in JS first, because Postgres rejects DO UPDATE touching one row twice in a statement. Alternatively, keep append-only and add a separate `outage_eta_updates` table.

### F4 — Low-Medium: a Postgres outage is invisible to the cron, which reports success
- **Sequence:**
  1. Postgres is unreachable during a GitHub Actions run.
  2. `saveOutageBatch` catches each insert error and returns 0 (`outage-history.ts:39-42`).
  3. `collectDistrictHistory` records `rowsInserted: 0` with no `error` (`collect-history.ts:30-31`).
  4. `summarizeCollection` reports `success: true, errors: 0` (`:75-87`).
  5. `scripts/collect-history.ts:19-22` exits 0.

  Nothing alerts, and data is lost for the whole outage. This was found while extracting ground truth (the "never throws" contract vs. the cron's failure exit), then confirmed by test.
- **Test:** `specs/repro/history.test.ts` → "a Postgres outage…"
  ```
  rows saved: 0; insert errors logged+swallowed: 12; summary: {"success":true,"districts":12,"rowsFetched":12,"rowsInserted":0,"errors":0}
  ✖ AssertionError: a run that saved nothing because the DB was down must not report success   true !== false
  ```
- **Fix (not applied):** have `saveOutageBatch` return `{ inserted, error? }` (still never throwing) and propagate `error` into `CollectionResult`. The live path keeps ignoring it; the cron fails.

### F5 — Low: `useKeyedState` restores the old value on A → B → A, so the urgency filter and the stats panel reappear after switching back
- **Sequence** (one mount, before navigation commits):
  1. On Faridabad (`/`) the user picks the "major" urgency chip and expands the stats.
  2. They pick Hisar (picked = 3, filter shown as null, `router.push('/hisar')` in flight).
  3. They pick Faridabad again before `/hisar` commits.
  4. `selectedDistrict` is back to `"10"`, and the stored `{key:'10', value:'major'}` matches again, so the filter comes back as "major" and the stats panel as expanded.

  This contradicts `use-keyed-state.ts:6` and `OutageDashboard.tsx:79`. The window is the navigation latency, which can be seconds on slow mobile networks.

  If Next.js does **not** remount the page when the `[district]` param changes (not verifiable without `node_modules`), the impact is much larger: after `/` → `/hisar` → browser Back, `pickedDistrict`'s stored `{key:'10', value:'3'}` would match again and show **Hisar's data on Faridabad's URL**. Checking that in a browser is worthwhile.
- **Code:** `lib/use-keyed-state.ts:13-14`, `components/OutageDashboard.tsx:69-80`, `components/MobileStatusBar.tsx:50`.
- **Test:** `specs/repro/keyed-state.test.ts`
  ```
  after A→B→A: selected=10 urgencyFilter="major" statsExpanded=true
  ✖ AssertionError: OutageDashboard.tsx:79 "switching district clears them" …   'major' !== null
  ```
- **Fix (not applied):** reset the stored pair when the key changes, using React's "adjust state during render" pattern: `if (state.key !== key) setState({ key, value: initial })`, still returning `initial` for that render.

### Accepted behaviour (not bugs)
- **A1 — `skipJustified` violation (history, seed `0x3e07`).** A DB failure still takes the instance's 10-minute throttle slot (reserved at `collect-history.ts:114` before the save), so later live polls skip although nothing was saved. This matches the comment at `collect-history.ts:91-95`: "best-effort … the cron path keeps history fresh". (With F4, the cron also fails silently in that case.)
- **A2 — errors are not cached.** Every request after a failure re-hits DHBVN. This is deliberate: "Drop the in-flight entry so the next caller retries immediately" (`dhbvn-api.ts:155`). Modelled in `errorNotCachedTest`.

## Places where docs and code disagree
1. `dhbvn-route.ts:10-11` says cache-busting strings can't force the expensive path. District spellings can (F1).
2. `dhbvn-api.ts:62` says the cache is "keyed by district". It is keyed by the raw query string (F1).
3. `use-keyed-state.ts:6` says it "resets to `initial` whenever `key` changes". It does not on a return to an earlier key (F5).
4. `outage-history.ts:15` ("should NEVER throw") conflicts with `scripts/collect-history.ts:19-22`: the cron only fails on `failures`, so DB errors can never fail it (F4).
5. `collect-history.ts:101-102` says "The max staleness window equals the cron cadence". The throttle is 10 min while the cron is every 15 min (CLAUDE.md), and GitHub cron lags. The comment is inaccurate, but the effect is harmless.

## Skipped targets
- **Telegram subscriber state** (`handler.ts:62-128`). The read-then-write race (`/stop` racing a district pick, leaving the chat lapsed after "subscribed") needs two webhook deliveries for the **same chat** to run concurrently. Bot traffic is low, and Telegram usually serialises per-chat updates. The webhook dedupe map (`webhook/route.ts:35-51`) is per-instance, and Telegram only retries on non-2xx, which this route never returns. Not modelled, not reported.
- **GitHub Actions cancel-in-progress starvation** of later district batches: speculative, since runs take seconds against a 15-minute cadence.
- **`HistoryTable` reducer, BrowseTab catalog/disclosure, PDF export**: synchronous state machines with no timing; unit tests fit better.

## Notes for anyone keeping these files
- `specs/repro/*.ts` sits inside `tsconfig.json`'s `**/*.ts` include and knip's default project, so **committing them as-is would probably fail `npm run build`**: knip would flag unused files, and `next build` would type-check them. Add `specs` to `tsconfig.json` `exclude` and to knip's `ignore` first.
- Only `specs/` was added. No source file was modified, and nothing was committed.

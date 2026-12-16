# CLAUDE.md

## Deployment
- Vercel: https://dhbvn.vercel.app, auto-deploys on push to `main`.
- `vercel.json` `ignoreCommand` skips the build when a push only changes root `*.md` files, `docs/` or `specs/`. `public/**/SKILL.md` is served, so changing it still deploys.
- Hobby plan was paused Oct 30 – Nov 29, 2026 for Fluid Active CPU overuse. Keep CPU off Vercel: recurring jobs go in GitHub Actions, user-triggered DB writes are throttled.

## Data Sources
| Source | Where | Refresh |
|---|---|---|
| Live outages | `GET /api/dhbvn?district=X` (DHBVN XML API) | Client polls every 5 min |
| Feeder catalog (CIN) | `public/data/feeders/{circle}.json`, built by `scripts/parse-cin-pdfs.py` | `refresh-feeders.yml`, 1st of each month 2am UTC |
| District → circle map | `public/data/districts.json`, loaded by `lib/district.ts` | Manual |

Browse tab = all catalog feeders, with live-down ones highlighted. Live feeders missing from the catalog go in "Others".

Shared helpers — use these, don't re-implement: `findDistrict(idOrName)` / `districtLabel()` / `DEFAULT_DISTRICT_ID` (`lib/district.ts`), `routeForDistrictId()` / `historyRouteForDistrictId()` (`lib/district-slug.ts`), `markdownResponse()` (`lib/markdown-response.ts`), `URGENCY_LEVELS` / `URGENCY_LABEL` / `getUrgencyLevel()` (`lib/utils.ts`), `districtStaticParams()` / `nonDefaultDistrictFromParams()` (`lib/district-slug.ts`) + `resolveDistrictPage()` (`lib/district-route.ts`) for `app/[district]/…` routes, `renderBoardImage()` (`lib/og-image.tsx`), `summarizeCollection()` (`lib/database/collect-history.ts`).

## Checks
`npm run build` = `npm run check && next build`, so every Vercel deploy and preview is gated. `next build` also type-checks.
- `npm run dupes`: jscpd (config in `.jscpd.json`). Fails on any clone of 50+ tokens and 5+ lines, or more than 1% duplication. Fix a clone by extracting a shared helper; only mark it `// jscpd:ignore-start` / `-end` if the repeat is intentional.
- `npm run knip`: fails on unused files, exports or dependencies.
- `npm run check`: runs both.

## Live Feed Pipeline (`lib/dhbvn-api.ts`)
1. Parse XML with `fast-xml-parser` (repeated tags forced to arrays). Throw if `RESULT.RESULTS[0]` is missing.
2. Drop rows without `FEEDER` or `START_TIME`. Other fields default to `''`.
3. Keep active rows only (`isOutageActive()` in `lib/utils.ts`): restoration time (IST) in the future, or, if blank, `start_time` within 24h (`NO_ETA_ACTIVE_WINDOW_MS`).
4. Group by normalized feeder name (areas merged), sort by feeder.

- Since ~Dec 6, 2026 DHBVN leaves restoration time blank on almost every row. `''` = ETA unknown (`restorationLabel()`, urgency `unknown`).
- `fetchAllDHBVNRawRows()`: per-instance 60s cache + in-flight dedupe, 10s upstream timeout (`DHBVN_TIMEOUT_MS`). The cache key is the district string, so routes redirect non-canonical spellings (`010`, `10.0`) to `?district=<id>` first.
- `/api/dhbvn/history`: per-instance 60s cached `count(*)`.
- Search, urgency filter and PDF are client-side only.

```ts
interface DHBVNData { feeder: string; areas: string[]; start_time: string; restoration_time: string; reason: string } // times in IST
```

## History Collection
Raw rows (including expired) go to Postgres `outage_history`:
- **Cron:** `.github/workflows/collect-history.yml` (every 15 min) runs `npx tsx scripts/collect-history.ts`, all 12 districts in batches of 3. `GET /api/cron/collect-history` is a manual fallback only.
- **Live:** `/api/dhbvn` fire-and-forgets `collectDistrictHistoryThrottled()` (10-min per-instance backoff), reusing the same fetch.
- Unique index `(district_id, feeder, start_time)`. A repeat sighting updates `restoration_time`/`reason` to the newest non-blank value (DHBVN often publishes the ETA late); a blank never erases a known value. No TTL.
- DB errors never affect the API response, but they do fail the cron run (`saveOutageBatch()` throws, `collectDistrictHistory()` reports it).
- Shared code: `lib/database/collect-history.ts`.

## State Machines
Rules:
- One discriminated-union value per flow, carrying only that state's data. No parallel `loading`/`error`/`isX` booleans.
- Reset per-district UI state with `useKeyedState(district, init)` (`lib/use-keyed-state.ts`) or `key={district}`, never `useEffect(() => setX(init), [district])`.
- A failed lookup is its own state, never "nothing found".
- Expose state via `data-*` attributes and ARIA (`aria-expanded`/`pressed`/`sort`/`busy`).

| Machine | Where | States | Notes |
|---|---|---|---|
| Remote fetch | `lib/use-remote-data.ts` `useRemoteData(url, {refreshMs, keepPrevious})` | `loading` · `ready{refreshing}` · `error{data?}` | Aborts stale requests. Polls only while visible. Returns `[state, retry]`. |
| Live board | `OutageDashboard.tsx` `Board` / `toBoard()` | `loading` · `error` · `clear`/`active{outages, updatedAt, refreshing, refreshError}` | `refreshError` keeps the last data and shows a "Couldn't refresh" banner. `data-feed-phase`, `data-feed-refreshing`, `data-feed-stale` on `<main>`. |
| Selected district | `OutageDashboard.tsx` | URL + optimistic pick | Pick shows instantly, dropped once the route matches. |
| Urgency filter | `OutageDashboard.tsx`, `UrgencyFilterChips.tsx` | `null` · `major` · `moderate` · `minor` · `unknown` | Keyed by district. `unknown` = no ETA. `data-urgency`, `aria-pressed`. |
| PDF export | `OutageDashboard.tsx` `ExportStatus` | `unavailable` · `ready` · `working` · `failed` | `data-export-status`. |
| Feeder catalog | `BrowseTab.tsx` `CatalogState` | `loading` · `unpublished` · `failed` · `ready` | `unpublished` = `circles: null`. Cached circles render synchronously. `data-catalog-status`. |
| Division panel | `BrowseTab.tsx` `Disclosure` / `disclosureOf()` | `collapsed` → `preview` (30 rows) → `full` | Start collapsed. While searching: all `full`, headers inert. `data-disclosure`. |
| History query | `HistoryTable.tsx` `queryReducer` | `{page, pageSize, search, sort, order}` | Non-paging actions reset `page` to 1. Search commits after 300ms. |
| History table | `HistoryTable.tsx` | `useRemoteData(…, {keepPrevious: true})` | `data-history-status`. |
| District picker | `DistrictSelect.tsx` | `closed` ⇄ `open`; sheet drag `null` ⇄ `{startY, dy}` | Escape closes. Dropdown supports arrows/Home/End/Enter. |
| Telegram subscriber | `lib/telegram/handler.ts` `SubscriberState` | `new` · `active` · `lapsed` | `lapsed` = `is_active=false`. A district pick re-activates. |
| Telegram lookup | `lib/telegram/templates.ts` `OutageLookup` | `ok{outages}` · `unavailable` | DHBVN down → "couldn't reach DHBVN". |
| First-visit hint | `MobileStatusBar.tsx` | unseen → hinting → seen | `localStorage['dhbvn_seen']`. |
| Raw-rows cache | `lib/dhbvn-api.ts` | empty → in-flight → fresh (60s) → stale | `inFlightFetches` + `rawRowsCache`. |

## District → Circle Mapping (`public/data/districts.json`)
`circles`: absent = same as the district name · array = explicit circle names · `null` = no CIN catalog.

| District | `circles` | Why |
|---|---|---|
| Mahendargarh | `["Narnaul"]` | Circle named after Narnaul |
| Gurugram | `["Gurugram-1", "Gurugram-2"]` | Two circles |
| Nuh, Charkhi Dadri | `null` | DHBVN publishes no CIN |

- Feeder file: `public/data/feeders/{circle.toLowerCase()}.json`.
- PDF: `circle_to_pdf()` in `scripts/parse-cin-pdfs.py` → `{name}_Circle_CIN.pdf`, with a trailing `-N` joined on (`Gurugram-1` → `Gurugram1_Circle_CIN.pdf`).
- Rename/add a circle: edit `districts.json`, rename/remove the old feeder JSON, re-run `refresh-feeders.yml`.

## Quint Specs (`specs/`)
Quint models of the timing-sensitive logic, with failing-then-fixed reproduction tests. See `specs/REPORT.md`.
- `rawcache.qnt` (raw-rows cache + dedupe), `history.qnt` (cron + live history writers), `client.qnt` (district switch + keyed state).
- `quint test specs/<file>.qnt`; `quint run specs/<file>.qnt --invariants "..."`.
- Repro tests: `npx tsx --test specs/repro/<file>.test.ts`. They stub third-party packages (`specs/repro/stubs`), so they run without `node_modules`.
- `specs/` is excluded from `tsconfig.json`, knip and the Vercel build. Update a model in the same commit as the code it describes.

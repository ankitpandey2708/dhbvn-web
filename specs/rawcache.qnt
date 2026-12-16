// Model of the per-instance raw-rows cache + in-flight dedupe used by the live feed.
//   lib/dhbvn-api.ts:62-162  (rawRowsCache, inFlightFetches, fetchAllDHBVNRawRows)
//   lib/dhbvn-route.ts:34-64 (handleDhbvnGet: param validation, cache key = raw `district` string)
//
// Abstractions (and what they could hide):
// - ONE Vercel instance. Cross-instance duplication is accepted by design ("per-instance cache").
//   Hides: nothing about per-instance ordering; hides cross-instance thundering herd.
// - ONE real district (10) reachable through two query strings "10" and "010". Both pass
//   validation (dhbvn-route.ts:49-50: Number("010") === 10 and findDistrict(10) exists) and
//   are used verbatim as the cache/in-flight key (dhbvn-api.ts:139). Other aliases ("1e1",
//   " 10", "10.0", "+10") behave identically, so two keys are enough to expose aliasing.
// - Time is an integer tick (~20 s). TTL = 3 ticks (60 s, dhbvn-api.ts:68). MAX_WAIT = 3 ticks
//   (60 s), used as the bound any single HTTP request should complete within.
// - DHBVN's data is a version counter `upstreamVer`; a fetch snapshots it when it resolves.
//   Hides: data that is already old when the fetch completes (cache `at` is completion time,
//   dhbvn-api.ts:150), so real age can be TTL + fetch duration. Not checked here.
// - Response bodies, XML parsing and filtering are dropped (pure transforms).
// - 3 concurrent callers (request handlers). Each can issue a new request once done.
module rawcache {
  pure val KEYS = Set("10", "010")
  pure val CALLERS = Set(1, 2, 3)
  pure val TTL = 3
  pure val MAX_WAIT = 3
  pure val NONE = -1

  // ---- state -------------------------------------------------------------
  var now: int
  var upstreamVer: int
  // rawRowsCache: key -> entry (at, ver); at == NONE means no entry (dhbvn-api.ts:67)
  var cacheAt: str -> int
  var cacheVer: str -> int
  // inFlightFetches: key -> promise present? (dhbvn-api.ts:136) + when it started
  var inFlight: str -> bool
  var inFlightSince: str -> int
  // request handlers: st in {idle, waiting, served, failed}; how = "hit" | "fetch" | "join"
  var callers: int -> { st: str, key: str, since: int, ver: int, how: str, age: int }
  var upstreamCalls: int

  pure val IDLE = { st: "idle", key: "10", since: 0, ver: NONE, how: "", age: NONE }

  action init = all {
    now' = 0,
    upstreamVer' = 0,
    cacheAt' = KEYS.mapBy(k => NONE),
    cacheVer' = KEYS.mapBy(k => NONE),
    inFlight' = KEYS.mapBy(k => false),
    inFlightSince' = KEYS.mapBy(k => NONE),
    callers' = CALLERS.mapBy(c => IDLE),
    upstreamCalls' = 0,
  }

  def cacheFresh(k: str): bool = cacheAt.get(k) != NONE and now - cacheAt.get(k) < TTL

  // ---- events ------------------------------------------------------------

  // A GET /api/dhbvn?district=<k> arrives (dhbvn-route.ts:39-58) and calls
  // fetchAllDHBVNRawRows(k) (dhbvn-api.ts:138-161).
  action request(c: int, k: str): bool = all {
    callers.get(c).st != "waiting",
    if (cacheFresh(k)) all {
      // dhbvn-api.ts:140-143 — fresh cache hit returns synchronously
      callers' = callers.set(c, { st: "served", key: k, since: now, ver: cacheVer.get(k), how: "hit", age: now - cacheAt.get(k) }),
      inFlight' = inFlight, inFlightSince' = inFlightSince, upstreamCalls' = upstreamCalls,
    } else if (inFlight.get(k)) all {
      // dhbvn-api.ts:145-146 — join the pending promise
      callers' = callers.set(c, { st: "waiting", key: k, since: now, ver: NONE, how: "join", age: NONE }),
      inFlight' = inFlight, inFlightSince' = inFlightSince, upstreamCalls' = upstreamCalls,
    } else all {
      // dhbvn-api.ts:148-161 — start an upstream POST (no AbortSignal / timeout, :87-93)
      callers' = callers.set(c, { st: "waiting", key: k, since: now, ver: NONE, how: "fetch", age: NONE }),
      inFlight' = inFlight.set(k, true),
      inFlightSince' = inFlightSince.set(k, now),
      upstreamCalls' = upstreamCalls + 1,
    },
    now' = now, upstreamVer' = upstreamVer, cacheAt' = cacheAt, cacheVer' = cacheVer,
  }

  // Upstream fetch for key k resolves OK (dhbvn-api.ts:149-153): cache set with at = now
  // (completion time), in-flight entry deleted, every awaiting caller gets the rows.
  action resolveOk(k: str): bool = all {
    inFlight.get(k),
    cacheAt' = cacheAt.set(k, now),
    cacheVer' = cacheVer.set(k, upstreamVer),
    inFlight' = inFlight.set(k, false),
    inFlightSince' = inFlightSince.set(k, NONE),
    callers' = CALLERS.mapBy(c =>
      if (callers.get(c).st == "waiting" and callers.get(c).key == k)
        { ...callers.get(c), st: "served", ver: upstreamVer, age: 0 }
      else callers.get(c)),
    now' = now, upstreamVer' = upstreamVer, upstreamCalls' = upstreamCalls,
  }

  // Upstream fetch rejects (HTTP error, empty body, bad XML; dhbvn-api.ts:95-110, 154-159):
  // in-flight entry dropped, cache untouched, all joined callers get the error (route → 500).
  action resolveErr(k: str): bool = all {
    inFlight.get(k),
    inFlight' = inFlight.set(k, false),
    inFlightSince' = inFlightSince.set(k, NONE),
    callers' = CALLERS.mapBy(c =>
      if (callers.get(c).st == "waiting" and callers.get(c).key == k)
        { ...callers.get(c), st: "failed" }
      else callers.get(c)),
    now' = now, upstreamVer' = upstreamVer, cacheAt' = cacheAt, cacheVer' = cacheVer,
    upstreamCalls' = upstreamCalls,
  }

  // Environment: time passes. Nothing in the code reacts to time except the TTL check;
  // in particular nothing times out a pending fetch.
  action tick: bool = all {
    now' = now + 1,
    upstreamVer' = upstreamVer, cacheAt' = cacheAt, cacheVer' = cacheVer,
    inFlight' = inFlight, inFlightSince' = inFlightSince, callers' = callers,
    upstreamCalls' = upstreamCalls,
  }

  // Environment: DHBVN publishes new outage data.
  action upstreamChange: bool = all {
    upstreamVer' = upstreamVer + 1,
    now' = now, cacheAt' = cacheAt, cacheVer' = cacheVer,
    inFlight' = inFlight, inFlightSince' = inFlightSince, callers' = callers,
    upstreamCalls' = upstreamCalls,
  }

  action step = {
    nondet c = CALLERS.oneOf()
    nondet k = KEYS.oneOf()
    any { request(c, k), resolveOk(k), resolveErr(k), tick, upstreamChange }
  }

  // ---- properties ----------------------------------------------------------

  // Intended: "in-flight dedupe across concurrent callers" (dhbvn-api.ts:134) and
  // "cache-busting strings can't force the expensive path" (dhbvn-route.ts:10-11).
  // All keys alias district 10, so at most one upstream fetch may be in flight.
  val singleFetchPerDistrict: bool = KEYS.filter(k => inFlight.get(k)).size() <= 1

  // A cache hit must never serve an entry at or past its TTL (dhbvn-api.ts:141).
  val cacheHitWithinTtl: bool = CALLERS.forall(c =>
    callers.get(c).how == "hit" implies (callers.get(c).age >= 0 and callers.get(c).age < TTL))

  // Every request finishes (served or failed) within MAX_WAIT ticks.
  val boundedWait: bool = CALLERS.forall(c =>
    callers.get(c).st == "waiting" implies now - callers.get(c).since <= MAX_WAIT)

  // At most one upstream fetch per key at a time (dedupe works for a single key).
  // Checked through the counter: calls never exceed resolutions + pending.
  val dedupePerKey: bool = CALLERS.forall(c => CALLERS.forall(d =>
    (c != d and callers.get(c).st == "waiting" and callers.get(d).st == "waiting"
      and callers.get(c).key == callers.get(d).key)
    implies not(callers.get(c).how == "fetch" and callers.get(d).how == "fetch")))

  // ---- witnesses (must be reachable) ------------------------------------
  val wTwoShareFetch: bool = CALLERS.exists(c => CALLERS.exists(d =>
    c != d and callers.get(c).st == "waiting" and callers.get(d).st == "waiting"
    and callers.get(c).key == callers.get(d).key))
  val wCacheHit: bool = CALLERS.exists(c => callers.get(c).how == "hit")
  val wCacheExpired: bool = KEYS.exists(k => cacheAt.get(k) != NONE and not(cacheFresh(k)))
  val wFetchFailed: bool = CALLERS.exists(c => callers.get(c).st == "failed")
  val wLongWait: bool = CALLERS.exists(c => callers.get(c).st == "waiting" and now - callers.get(c).since >= 2)
  val wBothKeysCached: bool = KEYS.forall(k => cacheAt.get(k) != NONE)

  // ---- scenario tests ---------------------------------------------------

  // Burst of users on the same key shares one upstream fetch.
  run dedupeTest =
    init
      .then(request(1, "10"))
      .then(request(2, "10"))
      .expect(upstreamCalls == 1 and wTwoShareFetch)
      .then(resolveOk("10"))
      .expect(callers.get(1).st == "served" and callers.get(2).st == "served")

  // Within TTL a new request is a cache hit; after TTL it refetches.
  run ttlTest =
    init
      .then(request(1, "10")).then(resolveOk("10"))
      .then(tick).then(request(2, "10"))
      .expect(callers.get(2).how == "hit" and upstreamCalls == 1)
      .then(tick).then(tick).then(request(3, "10"))
      .expect(callers.get(3).how == "fetch" and upstreamCalls == 2)

  // A failure is not cached: the next caller retries immediately (dhbvn-api.ts:155).
  run errorNotCachedTest =
    init
      .then(request(1, "10")).then(resolveErr("10"))
      .then(request(2, "10"))
      .expect(callers.get(1).st == "failed" and callers.get(2).how == "fetch" and upstreamCalls == 2)

  // Alias: "010" bypasses both the cache and the in-flight entry for "10".
  run aliasBypassTest =
    init
      .then(request(1, "10"))
      .then(request(2, "010"))
      .expect(upstreamCalls == 2 and not(singleFetchPerDistrict))
}

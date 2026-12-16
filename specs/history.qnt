// Model of outage-history collection: two writer kinds into Postgres `outage_history`.
//   Cron:  .github/workflows/collect-history.yml → scripts/collect-history.ts →
//          lib/database/collect-history.ts:47-72 collectAllDistrictsHistory()
//   Live:  lib/dhbvn-route.ts:58-64 → collect-history.ts:104-116 collectDistrictHistoryThrottled()
//   Store: lib/database/outage-history.ts:17-43 saveOutageBatch() — INSERT … ON CONFLICT DO NOTHING
//          on unique (district_id, feeder, start_time) (lib/database/schema.ts:47-48)
//
// Abstractions (and what they could hide):
// - ONE district and ONE outage (one dedup key). Rows for other keys are independent under the
//   unique index. Hides: cross-key effects inside one batch (e.g. duplicate keys in one INSERT).
// - The outage's restoration_time is a version number `upstream` (0 = blank '', 1, 2, … = each
//   later ETA DHBVN publishes). Larger = newer. Feeder/area/reason dropped: reason has the same
//   first-write-wins fate as restoration_time, so it is covered by the same property.
// - A save's snapshot is the upstream value when its writer started. The live path really
//   reuses rows from the 60 s raw-rows cache (dhbvn-api.ts:140-143); that extra staleness is
//   dropped. Hides: live saves carrying ≤60 s old data.
// - Time tick = 5 min. THROTTLE = 2 ticks (10 min, collect-history.ts:97). Cron may fire at any
//   time (GitHub schedule lag/ manual dispatch), not on a fixed cadence.
// - 2 Vercel instances, each with its own `lastCollectAt` map; cold start wipes it.
// - Writes are async: a started save completes later, in any order, or hits a DB failure.
module history {
  pure val INSTANCES = Set(1, 2)
  pure val THROTTLE = 2
  pure val MAX_VER = 3
  pure val NONE = -1

  var now: int
  var upstream: int                       // current restoration_time version at DHBVN
  var lastCollectAt: int -> int           // per instance (collect-history.ts:96); NONE = absent
  var prevLiveStart: int -> int           // previous live save start per instance (for throttle rule)
  var lastLiveStart: int -> int
  var pending: Set[{ w: str, snap: int, seq: int }]   // saves in flight
  var seq: int
  var db: int                             // stored restoration_time version; NONE = no row
  var newestSaved: int                    // newest snapshot any successful save carried
  var dbDown: bool
  var unjustifiedSkip: bool               // last live request skipped though nothing was saved

  action init = all {
    now' = 0, upstream' = 0,
    lastCollectAt' = INSTANCES.mapBy(i => NONE),
    prevLiveStart' = INSTANCES.mapBy(i => NONE),
    lastLiveStart' = INSTANCES.mapBy(i => NONE),
    pending' = Set(), seq' = 0, db' = NONE, newestSaved' = NONE,
    dbDown' = false, unjustifiedSkip' = false,
  }

  // A user GET on instance i (dhbvn-route.ts:58-64) → collectDistrictHistoryThrottled
  // (collect-history.ts:109-115). Skip if collected < THROTTLE ago; otherwise reserve the slot
  // BEFORE awaiting (line 114) and start a save with the prefetched rows.
  action liveRequest(i: int): bool = {
    val last = lastCollectAt.get(i)
    if (last != NONE and now - last < THROTTLE) all {
      // skipped (line 110-112)
      unjustifiedSkip' = (db == NONE and pending == Set()),
      lastCollectAt' = lastCollectAt, prevLiveStart' = prevLiveStart, lastLiveStart' = lastLiveStart,
      pending' = pending, seq' = seq,
      now' = now, upstream' = upstream, db' = db, newestSaved' = newestSaved, dbDown' = dbDown,
    } else all {
      lastCollectAt' = lastCollectAt.set(i, now),
      prevLiveStart' = prevLiveStart.set(i, lastLiveStart.get(i)),
      lastLiveStart' = lastLiveStart.set(i, now),
      pending' = pending.union(Set({ w: "live", snap: upstream, seq: seq })),
      seq' = seq + 1,
      unjustifiedSkip' = false,
      now' = now, upstream' = upstream, db' = db, newestSaved' = newestSaved, dbDown' = dbDown,
    }
  }

  // GitHub Actions run (collect-history.ts:47-72): fetches fresh rows and saves. No throttle.
  action cronRun: bool = all {
    pending' = pending.union(Set({ w: "cron", snap: upstream, seq: seq })),
    seq' = seq + 1,
    now' = now, upstream' = upstream, lastCollectAt' = lastCollectAt,
    prevLiveStart' = prevLiveStart, lastLiveStart' = lastLiveStart,
    db' = db, newestSaved' = newestSaved, dbDown' = dbDown, unjustifiedSkip' = unjustifiedSkip,
  }

  // A pending INSERT completes (outage-history.ts:25-42). DB down → error caught, returns 0,
  // nothing written (line 39-42), throttle slot stays reserved. Otherwise ON CONFLICT DO NOTHING:
  // the row is written only if the key is absent (line 35).
  action saveComplete(s: { w: str, snap: int, seq: int }): bool = all {
    pending.contains(s),
    pending' = pending.exclude(Set(s)),
    if (dbDown) all { db' = db, newestSaved' = newestSaved }
    else all {
      db' = if (db == NONE) s.snap else db,
      newestSaved' = if (s.snap > newestSaved) s.snap else newestSaved,
    },
    now' = now, upstream' = upstream, lastCollectAt' = lastCollectAt,
    prevLiveStart' = prevLiveStart, lastLiveStart' = lastLiveStart,
    seq' = seq, dbDown' = dbDown, unjustifiedSkip' = unjustifiedSkip,
  }

  // Environment: DHBVN fills in / changes the ETA for the same (feeder, start_time).
  action upstreamChange: bool = all {
    upstream < MAX_VER,
    upstream' = upstream + 1,
    now' = now, lastCollectAt' = lastCollectAt, prevLiveStart' = prevLiveStart,
    lastLiveStart' = lastLiveStart, pending' = pending, seq' = seq, db' = db,
    newestSaved' = newestSaved, dbDown' = dbDown, unjustifiedSkip' = unjustifiedSkip,
  }

  action tick: bool = all {
    now' = now + 1,
    upstream' = upstream, lastCollectAt' = lastCollectAt, prevLiveStart' = prevLiveStart,
    lastLiveStart' = lastLiveStart, pending' = pending, seq' = seq, db' = db,
    newestSaved' = newestSaved, dbDown' = dbDown, unjustifiedSkip' = unjustifiedSkip,
  }

  // Environment: Postgres becomes unreachable / recovers.
  action toggleDb: bool = all {
    dbDown' = not(dbDown),
    now' = now, upstream' = upstream, lastCollectAt' = lastCollectAt,
    prevLiveStart' = prevLiveStart, lastLiveStart' = lastLiveStart, pending' = pending,
    seq' = seq, db' = db, newestSaved' = newestSaved, unjustifiedSkip' = unjustifiedSkip,
  }

  // Environment: instance cold start wipes module state (collect-history.ts:93-94).
  action restart(i: int): bool = all {
    lastCollectAt' = lastCollectAt.set(i, NONE),
    prevLiveStart' = prevLiveStart.set(i, NONE),
    lastLiveStart' = lastLiveStart.set(i, NONE),
    now' = now, upstream' = upstream, pending' = pending, seq' = seq, db' = db,
    newestSaved' = newestSaved, dbDown' = dbDown, unjustifiedSkip' = unjustifiedSkip,
  }

  action step = {
    nondet i = INSTANCES.oneOf()
    any {
      liveRequest(i), cronRun, upstreamChange, tick, toggleDb, restart(i),
      if (pending != Set()) { nondet s = pending.oneOf() saveComplete(s) } else tick,
    }
  }

  // ---- properties ---------------------------------------------------------

  // No lost update: once a save carrying a newer restoration_time succeeds, the DB must not
  // keep an older one. (History is the only record of what DHBVN said; ML/analytics read it.)
  val dbHasNewestSaved: bool = newestSaved == NONE or db >= newestSaved

  // Per-instance throttle: two live saves from one instance are ≥ THROTTLE apart
  // ("Reserve the slot before awaiting so concurrent polls don't double-save", line 113).
  val liveThrottle: bool = INSTANCES.forall(i =>
    (prevLiveStart.get(i) != NONE and lastLiveStart.get(i) != NONE)
      implies lastLiveStart.get(i) - prevLiveStart.get(i) >= THROTTLE)

  // A live save is only skipped when something was actually collected (docstring line 100-102).
  val skipJustified: bool = not(unjustifiedSkip)

  // DB never holds a version DHBVN never published.
  val dbWellFormed: bool = db == NONE or (db >= 0 and db <= upstream)

  // ---- witnesses ----------------------------------------------------------
  val wWritersOverlap: bool =
    pending.exists(a => a.w == "cron") and pending.exists(b => b.w == "live")
  val wThrottleSkip: bool = INSTANCES.exists(i =>
    lastCollectAt.get(i) != NONE and now - lastCollectAt.get(i) < THROTTLE) and pending.size() >= 1
  val wUpstreamNewerThanDb: bool = db != NONE and upstream > db
  val wDbDownWithPending: bool = dbDown and pending.size() > 0
  val wTwoLiveSavesSameInstance: bool = INSTANCES.exists(i => prevLiveStart.get(i) != NONE)

  // ---- scenario tests ------------------------------------------------------
  run liveSaveThenThrottleTest =
    init.then(liveRequest(1))
      .expect(pending.size() == 1 and lastCollectAt.get(1) == 0)
      .then(liveRequest(1))
      .expect(pending.size() == 1)          // second poll within 10 min skipped
      .then(tick).then(tick).then(liveRequest(1))
      .expect(pending.size() == 2)          // window elapsed → saves again

  run cronLiveOverlapDedupTest =
    init.then(cronRun).then(liveRequest(1))
      .then(saveComplete({ w: "cron", snap: 0, seq: 0 }))
      .then(saveComplete({ w: "live", snap: 0, seq: 1 }))
      .expect(db == 0 and pending == Set())

  // The code's own behaviour: an ETA published after the first save never reaches the DB.
  run etaUpdateIsDroppedTest =
    init.then(cronRun).then(saveComplete({ w: "cron", snap: 0, seq: 0 }))
      .then(upstreamChange).then(cronRun)
      .then(saveComplete({ w: "cron", snap: 1, seq: 1 }))
      .expect(db == 0 and newestSaved == 1 and not(dbHasNewestSaved))
}

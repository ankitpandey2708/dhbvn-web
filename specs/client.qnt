// Model of client-side district switching inside ONE mounted <OutageDashboard>:
//   components/OutageDashboard.tsx:69-88  optimistic pick + per-district urgency filter + live feed
//   lib/use-keyed-state.ts:12-24          useKeyedState (keyed reset)
//   lib/use-remote-data.ts:51-129         useRemoteData reducer/project/effect (abort + key guard)
//   components/MobileStatusBar.tsx:50     statsExpanded uses the same keyed-state pattern
//
// Abstractions (and what they could hide):
// - The route district is fixed (ROUTE = "A") for the lifetime of the mount. A committed
//   navigation to another route is assumed to remount the page (Next.js keys page segments by
//   param; NOT verified here because node_modules is absent). Hides: any bug that needs state to
//   survive a route change (e.g. browser Back), and the Next.js router's handling of two
//   overlapping router.push() calls.
// - Districts: {A, B}. Filter values: "" (null) or "major" (stands for any non-null level).
// - React render + passive effect for a district change are one atomic step: the pick, the
//   abort of the old request and the dispatch('start') for the new URL happen together
//   (use-remote-data.ts:95-109). project() is pure and handles the pre-effect render, so this
//   hides nothing the code relies on. Poll ticks and manual retry are one `refetch` action
//   (both bump `attempt`, :117 and :127); visibility gating (:115) is dropped.
// - Responses carry the district they were requested for; payload contents are dropped.
module client {
  pure val ROUTE = "A"
  pure val DISTRICTS = Set("A", "B")
  pure val FILTERS = Set("", "major")

  // useKeyedState(initialDistrictId, null) for pickedDistrict  (OutageDashboard.tsx:69)
  var pick: { key: str, value: str }
  // useKeyedState(selectedDistrict, null) for urgencyFilter    (OutageDashboard.tsx:80)
  var filt: { key: str, value: str }
  var prevSelected: str
  // useRemoteData Internal (use-remote-data.ts:37-44); "" = null
  var rKey: str
  var dataKey: str
  var inFlight: bool
  var err: bool
  // outstanding fetches: id, district, aborted?
  var reqs: Set[{ id: int, d: str, aborted: bool }]
  var nextId: int
  var appliedAborted: bool   // an aborted request's result reached the reducer
  var visitedOther: bool     // selected has been != ROUTE at some point

  // ---- derived (render) ----
  def selectedOf(p: { key: str, value: str }): str =
    if (p.key == ROUTE and p.value != "") p.value else ROUTE          // OutageDashboard.tsx:70 + use-keyed-state.ts:14
  def filterOf(f: { key: str, value: str }, sel: str): str =
    if (f.key == sel) f.value else ""                                 // use-keyed-state.ts:14
  val selected: str = selectedOf(pick)
  val urgency: str = filterOf(filt, selected)
  // project() status for the current URL (use-remote-data.ts:65-76), keepPrevious = false
  val status: str =
    if (rKey == selected and err) "error"
    else if (dataKey == selected) "ready"
    else "loading"

  action init = all {
    pick' = { key: ROUTE, value: "" },
    filt' = { key: ROUTE, value: "" },
    prevSelected' = ROUTE,
    rKey' = ROUTE, dataKey' = "", inFlight' = true, err' = false,       // mount effect starts fetch
    reqs' = Set({ id: 0, d: ROUTE, aborted: false }), nextId' = 1,
    appliedAborted' = false, visitedOther' = false,
  }

  // Abort every outstanding request and start one for district d (effect cleanup + effect body,
  // use-remote-data.ts:95-109; reducer 'start' :53-54).
  action restartFetch(d: str): bool = all {
    reqs' = reqs.map(r => { ...r, aborted: true }).union(Set({ id: nextId, d: d, aborted: false })),
    nextId' = nextId + 1,
    rKey' = d, inFlight' = true, err' = false,
  }

  // User picks district d in DistrictSelect (OutageDashboard.tsx:72-75, use-keyed-state.ts:16-21).
  // router.push() is issued; its commit remounts (out of scope).
  action pickDistrict(d: str): bool = {
    val p2 = { key: ROUTE, value: d }
    val sel2 = selectedOf(p2)
    all {
      pick' = p2,
      prevSelected' = selected,
      visitedOther' = (visitedOther or sel2 != ROUTE),
      filt' = filt,
      if (sel2 != selected) restartFetch(sel2)
      else all { reqs' = reqs, nextId' = nextId, rKey' = rKey, inFlight' = inFlight, err' = err },
      dataKey' = dataKey, appliedAborted' = appliedAborted,
    }
  }

  // User toggles an urgency chip (OutageDashboard.tsx:80 setter, use-keyed-state.ts:16-21).
  action setFilter(f: str): bool = all {
    filt' = { key: selected, value: f },
    prevSelected' = selected,
    pick' = pick, rKey' = rKey, dataKey' = dataKey, inFlight' = inFlight, err' = err,
    reqs' = reqs, nextId' = nextId, appliedAborted' = appliedAborted, visitedOther' = visitedOther,
  }

  // 5-min poll tick or Retry button (use-remote-data.ts:112-127): same URL, attempt+1.
  action refetch: bool = all {
    restartFetch(selected),
    prevSelected' = selected,
    pick' = pick, filt' = filt, dataKey' = dataKey,
    appliedAborted' = appliedAborted, visitedOther' = visitedOther,
  }

  // A fetch settles (use-remote-data.ts:99-107). Aborted → callback returns early.
  // Otherwise dispatch success/failure; reducer ignores keys that are not the latest (:56, :59).
  action settle(r: { id: int, d: str, aborted: bool }, ok: bool): bool = {
    // :101 / :104 `if (controller.signal.aborted) return`, then reducer key guard :56 / :59
    val applies = not(r.aborted) and r.d == rKey
    all {
      reqs.contains(r),
      reqs' = reqs.exclude(Set(r)),
      appliedAborted' = (appliedAborted or (r.aborted and applies)),
      if (applies and ok) all { dataKey' = r.d, inFlight' = false, err' = false }
      else if (applies) all { dataKey' = dataKey, inFlight' = false, err' = true }
      else all { dataKey' = dataKey, inFlight' = inFlight, err' = err },
      prevSelected' = selected,
      pick' = pick, filt' = filt, rKey' = rKey, nextId' = nextId, visitedOther' = visitedOther,
    }
  }

  action step = {
    nondet d = DISTRICTS.oneOf()
    nondet f = FILTERS.oneOf()
    nondet ok = Set(true, false).oneOf()
    any {
      pickDistrict(d), setFilter(f), refetch,
      if (reqs != Set()) { nondet r = reqs.oneOf() settle(r, ok) } else refetch,
    }
  }

  // ---- properties ----------------------------------------------------------

  // "Filters belong to a district: switching district clears them in the same render"
  // (OutageDashboard.tsx:79; use-keyed-state.ts:6 "resets to `initial` whenever `key` changes").
  val filterResetOnSwitch: bool = selected != prevSelected implies urgency == ""

  // The board never shows another district's feed as this district's (keepPrevious = false).
  val boardMatchesSelected: bool = status == "ready" implies dataKey == selected

  // "Out-of-order responses are impossible" (use-remote-data.ts:22-23).
  val noStaleDispatch: bool = not(appliedAborted)

  // The fetch machine always tracks the selected district after a switch.
  val fetchTracksSelected: bool = rKey == selected

  // ---- witnesses ----------------------------------------------------------
  val wSwitchedBack: bool = visitedOther and selected == ROUTE and prevSelected != ROUTE
  val wFilterSet: bool = urgency != ""
  val wAbortedSettles: bool = reqs.exists(r => r.aborted)
  val wErrorShown: bool = status == "error"
  val wReady: bool = status == "ready" and selected != ROUTE

  // ---- scenario tests ------------------------------------------------------
  run pickShowsImmediatelyTest =
    init.then(pickDistrict("B"))
      .expect(selected == "B" and rKey == "B" and status == "loading")

  run filterClearedOnFirstSwitchTest =
    init.then(setFilter("major")).expect(urgency == "major")
      .then(pickDistrict("B")).expect(urgency == "")

  run staleResponseIgnoredTest =
    init.then(pickDistrict("B"))
      .then(settle({ id: 0, d: "A", aborted: true }, true))
      .expect(status == "loading" and dataKey == "")
      .then(settle({ id: 1, d: "B", aborted: false }, true))
      .expect(status == "ready" and dataKey == "B")
}

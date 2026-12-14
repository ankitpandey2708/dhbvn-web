'use client';

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { ChevronDown, ChevronRight, Search, X } from 'lucide-react';
import { DHBVNData } from '@/lib/dhbvn-api';
import { findDistrict } from '@/lib/district';
import { format } from 'date-fns';
import { normalizeFeederName, stripFeederSuffix, getUrgencyLevel, getUrgencyColor, parseOutageDate, restorationLabel, UrgencyLevel } from '@/lib/utils';
import { PulseDot } from '@/components/ui/PulseDot';

interface FeederEntry {
  division: string;
  sub_division: string;
  ss_name: string;
  feeder_name: string;
  cin_14: string;
}

// Module-level caches: circle name (lowercase) → in-flight request / loaded entries.
// `circleLoaded` lets a revisited district render its catalog synchronously (no loading flash).
const circleCache = new Map<string, Promise<FeederEntry[]>>();
const circleLoaded = new Map<string, FeederEntry[]>();

function circleToPath(circle: string): string {
  return `/data/feeders/${circle.toLowerCase()}.json`;
}

function fetchCircle(circle: string): Promise<FeederEntry[]> {
  const key = circle.toLowerCase();
  if (circleCache.has(key)) return circleCache.get(key)!;
  const promise = fetch(circleToPath(circle)).then(res => {
    if (!res.ok) throw new Error(`Catalog ${circle}: HTTP ${res.status}`);
    return res.json() as Promise<FeederEntry[]>;
  });
  promise.then(
    entries => circleLoaded.set(key, entries),
    // Failures are not cached, so the next visit to this district retries.
    () => circleCache.delete(key),
  );
  circleCache.set(key, promise);
  return promise;
}

/** Catalog state for `circles`, if it can be known without waiting. */
function initialCatalog(circles: string[] | null): CatalogState {
  if (!circles) return { status: 'unpublished' };
  const loaded = circles.map(c => circleLoaded.get(c.toLowerCase()));
  if (loaded.every(Boolean)) return { status: 'ready', feeders: loaded.flatMap(l => l!) };
  return { status: 'loading' };
}

/**
 * Feeder catalog (CIN) state for the selected district.
 * - `unpublished` — districts.json has `circles: null` (DHBVN publishes no CIN PDF).
 * - `failed`      — every circle file failed to load.
 * In both cases live outages still show, all in the "Others" bucket.
 */
type CatalogState =
  | { status: 'loading' }
  | { status: 'unpublished' }
  | { status: 'failed' }
  | { status: 'ready'; feeders: FeederEntry[] };

const CATALOG_NOTICE: Partial<Record<CatalogState['status'], string>> = {
  unpublished: 'DHBVN doesn’t publish a feeder catalog for this district — showing live outages only.',
  failed: 'Couldn’t load the feeder catalog — showing live outages only.',
};

/**
 * Disclosure of one division panel (or the "Others" bucket, id OTHERS):
 *   collapsed ──click──► preview (first COLLAPSED_LIMIT rows) ──"Show all"──► full
 *       ▲                   │                                                  │
 *       └──────click────────┴──────────────────click───────────────────────────┘
 * Every panel starts collapsed. While a search is active every panel with matches is
 * shown `full` and its header is inert, so results are never hidden; clearing the
 * search restores each panel's own state. Exposed as `data-disclosure` on each panel.
 */
type Disclosure = 'collapsed' | 'preview' | 'full';
const OTHERS = '__others__'; // panel id for live feeders missing from the catalog

interface Props {
  liveData: DHBVNData[];
  /** False until the live feed has answered for `selectedDistrict`. */
  liveReady: boolean;
  /** Parent must also pass `key={selectedDistrict}`, so per-district state resets on switch. */
  selectedDistrict: string;
  urgencyFilter?: UrgencyLevel | null;
}

const TH = 'text-left px-4 py-2.5 text-[11px] font-semibold text-neutral-500 uppercase tracking-[0.12em]';

// Cap rows rendered per expanded division to keep the DOM light on large catalogs.
// Active feeders are sorted first, so the cap only ever hides inactive catalog entries.
const COLLAPSED_LIMIT = 30;
const NO_FEEDERS: FeederEntry[] = [];

function FeederTableHead() {
  return (
    <thead>
      <tr className="border-b border-neutral-800/50">
        <th className={`${TH} w-[22%]`}>Feeder</th>
        <th className={`${TH} w-[30%]`}>Areas Affected</th>
        <th className={`${TH} w-[14%]`}>Start Time</th>
        <th className={`${TH} w-[16%]`}>Expected Restoration</th>
        <th className={TH}>Reason</th>
      </tr>
    </thead>
  );
}

/** One rendered feeder: a catalog entry (`live` set only if it's down) or an "Others" outage. */
interface FeederLine {
  key: string;
  name: string;
  /** Substation name, shown only when the feeder name is ambiguous within its division. */
  suffix?: string;
  live?: DHBVNData;
}

const DASH = <span className="text-neutral-600">—</span>;

function AreaChips({ areas }: { areas: string[] }) {
  return (
    <>
      {areas.map(area => (
        <span key={area} className="font-mono text-[11px] text-neutral-300 bg-neutral-800/70 border border-neutral-800 px-1.5 py-0.5 rounded-sm">
          {area}
        </span>
      ))}
    </>
  );
}

function urgencyStyle(live?: DHBVNData) {
  const colors = live ? getUrgencyColor(getUrgencyLevel(live.restoration_time)) : null;
  return { dot: colors?.dot ?? 'bg-neutral-700', text: colors?.text };
}

function formatOutageTime(s: string, pattern: string): string {
  const d = parseOutageDate(s);
  return d ? format(d, pattern) : restorationLabel(s);
}

/** Mobile layout of one feeder. */
function FeederCard({ line }: { line: FeederLine }) {
  const { live } = line;
  const style = urgencyStyle(live);
  return (
    <div className="px-4 py-2.5">
      <div className="flex items-start gap-2.5 min-w-0">
        <span className={`mt-1.5 flex-shrink-0 w-2 h-2 rounded-full ${style.dot}`} />
        <div className="min-w-0 flex-1">
          <p className="text-sm text-foreground font-mono">
            {line.name}
            {line.suffix && <span className="text-xs text-neutral-500 ml-1.5">· {line.suffix}</span>}
          </p>
          {live && (
            <>
              <div className="flex flex-wrap gap-1 mt-1"><AreaChips areas={live.areas} /></div>
              <div className="grid grid-cols-2 gap-2 mt-2">
                <div>
                  <p className="eyebrow text-neutral-500">Started</p>
                  <p className="font-mono text-xs text-neutral-300">{formatOutageTime(live.start_time, 'dd-MMM HH:mm')}</p>
                </div>
                <div>
                  <p className="eyebrow text-neutral-500">Est. Restore</p>
                  <p className={`font-mono text-xs ${style.text ?? 'text-neutral-300'}`}>{formatOutageTime(live.restoration_time, 'dd-MMM HH:mm')}</p>
                </div>
              </div>
              {live.reason && <p className="mt-1.5 text-xs text-neutral-500 line-clamp-2">{live.reason}</p>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Desktop table row of one feeder. */
function FeederRow({ line }: { line: FeederLine }) {
  const { live } = line;
  const style = urgencyStyle(live);
  return (
    <tr className={`transition-colors ${live ? 'hover:bg-neutral-800/20' : 'opacity-40 hover:opacity-60'}`}>
      <td className="px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className={`flex-shrink-0 w-2 h-2 rounded-full ${style.dot}`} />
          <span className="text-foreground font-mono text-[13px]">
            {line.name}
            {line.suffix && <span className="text-xs text-neutral-500 ml-1">· {line.suffix}</span>}
          </span>
        </div>
      </td>
      <td className="px-4 py-2.5">
        {live ? <div className="flex flex-wrap gap-1"><AreaChips areas={live.areas} /></div> : DASH}
      </td>
      <td className="px-4 py-2.5 text-neutral-400 font-mono text-xs">{live ? live.start_time : DASH}</td>
      <td className="px-4 py-2.5 font-mono text-xs">
        {live
          ? <span className={style.text ?? 'text-neutral-400'}>{formatOutageTime(live.restoration_time, 'dd-MMM-yyyy HH:mm')}</span>
          : DASH}
      </td>
      <td className="px-4 py-2.5 text-neutral-400 text-xs max-w-[200px] truncate">{live?.reason || DASH}</td>
    </tr>
  );
}

/** Clickable panel header: chevron, label, and a live-outage count badge. */
function PanelHeader({ label, count, open, inert, onToggle }: {
  label: string; count: number; open: boolean; inert: boolean; onToggle: () => void;
}) {
  return (
    <button
      onClick={onToggle}
      aria-expanded={open}
      aria-disabled={inert || undefined}
      className={`w-full flex items-center justify-between px-4 py-3 transition-colors ${inert ? 'cursor-default' : 'hover:bg-neutral-800/40'}`}
    >
      <div className="flex items-center gap-3 min-w-0">
        {open
          ? <ChevronDown className="w-4 h-4 text-neutral-400 flex-shrink-0" />
          : <ChevronRight className="w-4 h-4 text-neutral-400 flex-shrink-0" />}
        <span className="font-display font-semibold text-foreground text-sm tracking-wide truncate">{label}</span>
      </div>
      {count > 0 && (
        <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-sm bg-error-500/12 border border-error-500/25 text-error-400 text-xs font-mono font-semibold tabular flex-shrink-0 ml-2">
          <PulseDot size="xs" color="error" />
          {count}
        </span>
      )}
    </button>
  );
}

/** Expanded panel contents: cards on mobile, a table on desktop, plus "Show all" when capped. */
function PanelBody({ lines, total, onShowAll }: { lines: FeederLine[]; total: number; onShowAll?: () => void }) {
  const hidden = total - lines.length;
  const showAllLabel = `Show all ${total} feeders · ${hidden} more`;
  return (
    <>
      <div className="sm:hidden border-t border-neutral-800/50 divide-y divide-neutral-800/20">
        {lines.map(line => <FeederCard key={line.key} line={line} />)}
        {hidden > 0 && (
          <button onClick={onShowAll} className="w-full px-4 py-3 text-xs font-medium text-primary-400 hover:bg-neutral-800/30 transition-colors">
            {showAllLabel}
          </button>
        )}
      </div>
      <div className="hidden sm:block border-t border-neutral-800/50 overflow-x-auto">
        <table className="w-full text-sm">
          <FeederTableHead />
          <tbody className="divide-y divide-neutral-800/20">
            {lines.map(line => <FeederRow key={line.key} line={line} />)}
            {hidden > 0 && (
              <tr>
                <td colSpan={5} className="p-0">
                  <button onClick={onShowAll} className="w-full px-4 py-3 text-left text-xs font-medium text-primary-400 hover:bg-neutral-800/30 transition-colors">
                    {showAllLabel}
                  </button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

function circlesFor(districtId: string): string[] | null {
  const district = findDistrict(districtId);
  if (!district) return null;
  // circles absent → default to [district name]; circles null → no CIN data
  if ('circles' in district) return district.circles ?? null;
  return [district.name];
}

export function BrowseTab({ liveData, liveReady, selectedDistrict, urgencyFilter }: Props) {
  // The parent remounts this component per district (key), so the district is fixed for its lifetime.
  const [districtCircles] = useState(() => circlesFor(selectedDistrict));
  const [catalog, setCatalog] = useState<CatalogState>(() => initialCatalog(districtCircles));
  const [disclosure, setDisclosure] = useState<ReadonlyMap<string, Exclude<Disclosure, 'collapsed'>>>(new Map());
  const [search, setSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  // Fetch only the circles needed for this district, using the module-level cache.
  useEffect(() => {
    if (!districtCircles || catalog.status !== 'loading') return;
    let cancelled = false; // unmounted (district switched) before the response landed
    Promise.allSettled(districtCircles.map(fetchCircle)).then(results => {
      if (cancelled) return;
      const loaded = results.flatMap(r => (r.status === 'fulfilled' ? [r.value] : []));
      // Partial success (e.g. one of Gurugram's two circles) still shows what loaded.
      setCatalog(loaded.length > 0 ? { status: 'ready', feeders: loaded.flat() } : { status: 'failed' });
    });
    return () => { cancelled = true; };
  }, [districtCircles, catalog.status]);

  const districtFeeders = catalog.status === 'ready' ? catalog.feeders : NO_FEEDERS;

  // Build lookup: normalized live feeder name → DHBVNData
  const liveIndex = useMemo(() => {
    const map = new Map<string, DHBVNData>();
    for (const item of liveData) {
      const norm = normalizeFeederName(item.feeder);
      map.set(norm, item);
      const stripped = stripFeederSuffix(norm);
      if (stripped !== norm) map.set(stripped, item);
    }
    return map;
  }, [liveData]);

  const getLive = useCallback((feederName: string): DHBVNData | undefined => {
    const norm = normalizeFeederName(feederName);
    return liveIndex.get(norm) ?? liveIndex.get(stripFeederSuffix(norm));
  }, [liveIndex]);

  // Find feeder names that appear more than once in the same division
  const ambiguous = useMemo(() => {
    const seen = new Map<string, number>();
    for (const f of districtFeeders) {
      const key = `${f.division}::${f.feeder_name}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    const set = new Set<string>();
    for (const [key, count] of seen) {
      if (count > 1) set.add(key);
    }
    return set;
  }, [districtFeeders]);

  const { grouped, unmatched } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matchedKeys = new Set<string>();

    const map = new Map<string, FeederEntry[]>();
    for (const f of districtFeeders) {
      const live = getLive(f.feeder_name);
      if (live) matchedKeys.add(normalizeFeederName(live.feeder));

      if (q) {
        const matchesFeeder = f.feeder_name.toLowerCase().includes(q);
        const matchesArea = live?.areas.some(a => a.toLowerCase().includes(q)) ?? false;
        if (!matchesFeeder && !matchesArea) continue;
      }

      // Urgency filter: only hides non-matching active feeders; inactive always shown
      if (urgencyFilter && live) {
        if (getUrgencyLevel(live.restoration_time) !== urgencyFilter) continue;
      }
      if (!map.has(f.division)) map.set(f.division, []);
      map.get(f.division)!.push(f);
    }

    const grouped = [...map.entries()]
      .map(([division, feeders]) => {
        const activeCount = new Set(feeders.map(f => getLive(f.feeder_name)?.feeder).filter(Boolean)).size;
        const sorted = [...feeders].sort((a, b) => {
          const aActive = getLive(a.feeder_name) ? 1 : 0;
          const bActive = getLive(b.feeder_name) ? 1 : 0;
          if (aActive !== bActive) return bActive - aActive;
          return a.feeder_name.localeCompare(b.feeder_name);
        });
        return { division, feeders: sorted, activeCount };
      })
      .sort((a, b) => b.activeCount - a.activeCount || a.division.localeCompare(b.division));

    // Live feeders with no CIN catalog match
    const unmatched = liveData.filter(item => {
      if (matchedKeys.has(normalizeFeederName(item.feeder))) return false;
      if (q) {
        return item.feeder.toLowerCase().includes(q) ||
          item.areas.some(a => a.toLowerCase().includes(q));
      }
      return true;
    });

    return { grouped, unmatched };
  }, [districtFeeders, getLive, liveData, search, urgencyFilter]);

  const isSearching = search.trim().length > 0;

  /** The one place that decides what a panel shows. */
  const disclosureOf = (id: string): Disclosure =>
    isSearching ? 'full' : disclosure.get(id) ?? 'collapsed';

  const toggleDivision = (id: string) => {
    if (isSearching) return; // headers are inert during search
    setDisclosure(prev => {
      const next = new Map(prev);
      if (next.has(id)) next.delete(id);
      else next.set(id, 'preview');
      return next;
    });
  };

  const showAll = (id: string) => setDisclosure(prev => new Map(prev).set(id, 'full'));

  if (catalog.status === 'loading') {
    return (
      <div className="py-16 flex flex-col items-center gap-3 text-neutral-500">
        <span className="animate-flicker eyebrow text-primary-500">Loading feeder catalog</span>
        <span className="flex gap-1.5">
          {[0, 1, 2].map(i => (
            <span key={i} className="w-1.5 h-1.5 rounded-full bg-primary-500/60 animate-pulse" style={{ animationDelay: `${i * 150}ms` }} />
          ))}
        </span>
      </div>
    );
  }


  const catalogNotice = CATALOG_NOTICE[catalog.status];

  return (
    <div className="flex flex-col gap-3" data-catalog-status={catalog.status} aria-busy={!liveReady}>
      {catalogNotice && (
        <p role="status" className="text-xs text-neutral-500 px-1">{catalogNotice}</p>
      )}
      {!liveReady && (
        <p role="status" className="eyebrow text-primary-500 animate-flicker px-1">Checking live outages…</p>
      )}

      {/* Search box */}
      <div className="relative group">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-neutral-500 group-focus-within:text-primary-500 transition-colors pointer-events-none" />
        <input
          ref={searchRef}
          type="text"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search feeder or area in your division…"
          aria-label="Search feeder or area"
          className="w-full pl-9 pr-8 py-2.5 rounded-sm bg-neutral-900/70 border border-neutral-800 text-sm text-foreground placeholder:text-neutral-600 focus:outline-none focus:border-primary-500/60 focus:bg-neutral-900 transition-colors"
        />
        {isSearching && (
          <button
            onClick={() => { setSearch(''); searchRef.current?.focus(); }}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-primary-400 transition-colors"
            aria-label="Clear search"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {isSearching && grouped.length === 0 && (
        <p className="text-center text-neutral-500 text-sm py-8 font-mono">No feeders match &ldquo;{search}&rdquo;</p>
      )}

      {grouped.map(({ division, feeders, activeCount }) => {
        const state = disclosureOf(division);
        const visible = state === 'full' ? feeders : feeders.slice(0, COLLAPSED_LIMIT);
        return (
          <div key={division} className="rounded-sm board-panel overflow-hidden" data-disclosure={state}>
            <PanelHeader label={division} count={activeCount} open={state !== 'collapsed'} inert={isSearching}
              onToggle={() => toggleDivision(division)} />
            {state !== 'collapsed' && (
              <PanelBody
                total={feeders.length}
                onShowAll={() => showAll(division)}
                lines={visible.map(f => ({
                  key: f.cin_14,
                  name: f.feeder_name,
                  suffix: ambiguous.has(`${f.division}::${f.feeder_name}`) ? f.ss_name : undefined,
                  live: getLive(f.feeder_name),
                }))}
              />
            )}
          </div>
        );
      })}

      {/* Orphan bucket: live feeders not in CIN catalog. No row cap, so preview = full. */}
      {(() => {
        const visibleUnmatched = urgencyFilter
          ? unmatched.filter(item => getUrgencyLevel(item.restoration_time) === urgencyFilter)
          : unmatched;
        if (visibleUnmatched.length === 0) return null;
        const state = disclosureOf(OTHERS);
        return (
          <div className="rounded-sm board-panel overflow-hidden" data-disclosure={state}>
            <PanelHeader label="Others" count={visibleUnmatched.length} open={state !== 'collapsed'} inert={isSearching}
              onToggle={() => toggleDivision(OTHERS)} />
            {state !== 'collapsed' && (
              <PanelBody
                total={visibleUnmatched.length}
                lines={visibleUnmatched.map((item, idx) => ({ key: `${item.feeder}-${idx}`, name: item.feeder, live: item }))}
              />
            )}
          </div>
        );
      })()}
    </div>
  );
}

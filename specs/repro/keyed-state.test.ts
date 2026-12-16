// Replays client.qnt's filterResetOnSwitch violation (seed 0x170) against the real
// lib/use-keyed-state.ts. The component below is OutageDashboard.tsx:69-80 verbatim
// (minus router/JSX) plus MobileStatusBar.tsx:50; React's useState is the minimal
// hook runtime in stubs/react.mjs.
// Run: npx tsx --test specs/repro/keyed-state.test.ts
import { repo } from './stub-hooks.ts';
import { test, before } from 'node:test';
import assert from 'node:assert/strict';

/* eslint-disable @typescript-eslint/no-explicit-any */
let useKeyedState: <T>(key: string, initial: T) => readonly [T, (v: T) => void];
let render: (component: (p: any) => any, props: any) => any;
before(async () => {
  ({ useKeyedState } = (await import(repo('lib/use-keyed-state.ts'))) as any);
  ({ render } = (await import('react')) as any);
});

function Dashboard({ initialDistrictId }: { initialDistrictId: string }) {
  // OutageDashboard.tsx:69-70
  const [pickedDistrict, setPickedDistrict] = useKeyedState<string | null>(initialDistrictId, null);
  const selectedDistrict = pickedDistrict ?? initialDistrictId;
  // OutageDashboard.tsx:72-75 (router.push omitted: navigation has not committed yet)
  const handleDistrictChange = (id: string) => setPickedDistrict(id);
  // OutageDashboard.tsx:80
  const [urgencyFilter, setUrgencyFilter] = useKeyedState<string | null>(selectedDistrict, null);
  // MobileStatusBar.tsx:50
  const [statsExpanded, setStatsExpanded] = useKeyedState(selectedDistrict, false);
  return { selectedDistrict, urgencyFilter, statsExpanded, handleDistrictChange, setUrgencyFilter, setStatsExpanded };
}

test('switching district always clears per-district UI state (filterResetOnSwitch)', () => {
  const props = { initialDistrictId: '10' }; // on /, Faridabad
  let ui = render(Dashboard, props);

  ui.setUrgencyFilter('major');          // user filters Faridabad to "major"
  ui.setStatsExpanded(true);             // and expands the stats panel
  ui = render(Dashboard, props);
  assert.equal(ui.urgencyFilter, 'major');

  ui.handleDistrictChange('3');          // picks Hisar; router.push('/hisar') in flight
  ui = render(Dashboard, props);
  assert.equal(ui.selectedDistrict, '3');
  assert.equal(ui.urgencyFilter, null, 'first switch clears the filter');

  ui.handleDistrictChange('10');         // changes mind before /hisar commits: back to Faridabad
  ui = render(Dashboard, props);
  console.log(`  after A→B→A: selected=${ui.selectedDistrict} urgencyFilter=${JSON.stringify(ui.urgencyFilter)} statsExpanded=${ui.statsExpanded}`);
  assert.equal(ui.selectedDistrict, '10');
  assert.equal(ui.urgencyFilter, null,
    'OutageDashboard.tsx:79 "switching district clears them"; use-keyed-state.ts:6 "resets to initial whenever key changes"');
  assert.equal(ui.statsExpanded, false);
});

// ── District configuration — single source of truth ──
// Loaded from public/data/districts.json (manually maintained)

import districtConfig from '../public/data/districts.json';

interface District {
  id: number;
  name: string;
  circles?: string[] | null;
}

/** All districts with their IDs and names */
export const DISTRICTS: District[] = districtConfig.districts;

/** Faridabad: the default district (served at `/`). */
export const DEFAULT_DISTRICT_ID = 10;

/** Pre-computed select options (shared by page.tsx and DistrictSelect.tsx) */
export const DISTRICT_OPTIONS = DISTRICTS
  .map(d => ({ value: d.id.toString(), label: d.name }))
  .sort((a, b) => a.label.localeCompare(b.label));

/**
 * Resolve a district from an ID (number or numeric string, e.g. "10") or a
 * name (case-insensitive, e.g. "gurugram"). Returns undefined if unknown.
 */
export function findDistrict(query: string | number): District | undefined {
  const q = String(query).trim();
  const id = Number(q);
  if (q !== '' && Number.isInteger(id)) return DISTRICTS.find(d => d.id === id);
  const name = q.toLowerCase();
  return DISTRICTS.find(d => d.name.toLowerCase() === name);
}

/** Look up a district's name by its numeric ID */
export function getDistrictName(districtId: number | string): string {
  return findDistrict(districtId)?.name || 'Unknown';
}

/** Display label for a district ID, falling back to the default district. */
export function districtLabel(districtId: number | string): string {
  return findDistrict(districtId)?.name ?? findDistrict(DEFAULT_DISTRICT_ID)!.name;
}

/** Human-readable range of valid IDs, for error messages (e.g. "1–12"). */
export const DISTRICT_ID_RANGE = `${Math.min(...DISTRICTS.map(d => d.id))}–${Math.max(...DISTRICTS.map(d => d.id))}`;

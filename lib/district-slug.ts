import { DISTRICTS, DEFAULT_DISTRICT_ID, findDistrict } from './district';

export interface District {
  id: number;
  name: string;
}

export const FARIDABAD_ID = DEFAULT_DISTRICT_ID;

export function slugFor(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '-');
}

const SLUG_TO_DISTRICT = new Map<string, District>(
  DISTRICTS.map(d => [slugFor(d.name), { id: d.id, name: d.name }])
);

function districtFromSlug(slug: string): District | null {
  return SLUG_TO_DISTRICT.get(slug.toLowerCase()) ?? null;
}

export function districtFromId(id: number): District | null {
  const d = findDistrict(id);
  return d ? { id: d.id, name: d.name } : null;
}

export function historyRouteForDistrictId(id: number): string {
  const r = routeForDistrictId(id);
  return r === '/' ? '/history' : `${r}/history`;
}

export const NON_FARIDABAD_SLUGS: string[] = DISTRICTS
  .filter(d => d.id !== FARIDABAD_ID)
  .map(d => slugFor(d.name));

/** Props of every `app/[district]/…` route. */
export interface DistrictRouteParams {
  params: Promise<{ district: string }>;
}

/** `generateStaticParams` for `app/[district]/…` routes. Includes 'faridabad' so its redirect is reachable at build time. */
export function districtStaticParams() {
  return [...NON_FARIDABAD_SLUGS, slugFor('Faridabad')].map(district => ({ district }));
}

export async function districtFromParams(params: DistrictRouteParams['params']): Promise<District | null> {
  return districtFromSlug((await params).district);
}

/** The route's district, or null for unknown slugs and Faridabad (which has no per-slug metadata). */
export async function nonDefaultDistrictFromParams(params: DistrictRouteParams['params']): Promise<District | null> {
  const district = await districtFromParams(params);
  return district && district.id !== FARIDABAD_ID ? district : null;
}

export function routeForDistrictId(id: number): string {
  if (id === FARIDABAD_ID) return '/';
  const d = districtFromId(id);
  return d ? `/${slugFor(d.name)}` : '/';
}

import { notFound, redirect } from 'next/navigation';
import { districtFromParams, FARIDABAD_ID, type District, type DistrictRouteParams } from './district-slug';

/**
 * Resolve an `app/[district]/…` page's district: 404 for unknown slugs,
 * redirect Faridabad (the default district) to its unprefixed `faridabadPath`.
 */
export async function resolveDistrictPage(
  params: DistrictRouteParams['params'],
  faridabadPath: string,
): Promise<District> {
  const district = await districtFromParams(params);
  if (!district) notFound();
  if (district.id === FARIDABAD_ID) redirect(faridabadPath);
  return district;
}

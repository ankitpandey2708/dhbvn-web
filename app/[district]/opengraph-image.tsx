import { renderBoardImage, OG_SIZE } from '@/lib/og-image';
import { nonDefaultDistrictFromParams, type DistrictRouteParams } from '@/lib/district-slug';

export const runtime = 'edge';
export const size = OG_SIZE;
export const contentType = 'image/png';

export const alt = 'DHBVN Power Outage Tracker';

export default async function OGImage({ params }: DistrictRouteParams) {
  const district = await nonDefaultDistrictFromParams(params);
  return renderBoardImage(district?.name ?? 'Haryana');
}

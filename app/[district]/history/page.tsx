import type { Metadata } from 'next';
import { districtStaticParams, nonDefaultDistrictFromParams, type DistrictRouteParams } from '@/lib/district-slug';
import { resolveDistrictPage } from '@/lib/district-route';
import HistoryTable from '@/components/HistoryTable';

export const dynamicParams = false;

export const generateStaticParams = districtStaticParams;

export async function generateMetadata({ params }: DistrictRouteParams): Promise<Metadata> {
  const district = await nonDefaultDistrictFromParams(params);
  if (!district) return {};
  return {
    title: `${district.name} Outage History — DHBVN`,
    description: `Historical power outage records for ${district.name} district.`,
  };
}

export default async function HistoryRoute({ params }: DistrictRouteParams) {
  const district = await resolveDistrictPage(params, '/history');
  return <HistoryTable districtId={district.id} districtName={district.name} />;
}

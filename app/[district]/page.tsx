import type { Metadata } from 'next';
import DistrictPage from '@/components/DistrictPage';
import { SITE_URL } from '@/lib/dhbvn-config';
import { districtStaticParams, nonDefaultDistrictFromParams, slugFor, type DistrictRouteParams } from '@/lib/district-slug';
import { resolveDistrictPage } from '@/lib/district-route';

export const dynamicParams = false;

export const generateStaticParams = districtStaticParams;

export async function generateMetadata({ params }: DistrictRouteParams): Promise<Metadata> {
  const district = await nonDefaultDistrictFromParams(params);
  if (!district) return {};

  const canonical = `${SITE_URL}/${slugFor(district.name)}`;
  const title = `${district.name} Power Outage Tracker — Live DHBVN Updates`;
  const description = `Real-time power outage info for ${district.name}: affected feeders, areas, start times, expected restoration. Live data from DHBVN, updated every 5 minutes.`;

  return {
    title,
    description,
    alternates: { canonical },
    openGraph: {
      type: 'website',
      url: canonical,
      title,
      description,
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description: `Real-time power outage updates for ${district.name}, Haryana.`,
    },
  };
}

export default async function DistrictRoute({ params }: DistrictRouteParams) {
  return <DistrictPage district={await resolveDistrictPage(params, '/')} />;
}

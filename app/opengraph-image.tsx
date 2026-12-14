import { renderBoardImage, OG_SIZE } from '@/lib/og-image';

export const runtime = 'edge';
export const alt = 'Faridabad Power Outage Tracker — Live DHBVN Updates';
export const size = OG_SIZE;
export const contentType = 'image/png';

export default function OGImage() {
  return renderBoardImage('Faridabad');
}

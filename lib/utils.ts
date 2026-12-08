import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Check if an outage restoration time (given as an IST date string e.g.
 * "16-Apr-2025 10:24:00") has passed. Returns true if the outage is expired.
 * This is server-timezone-independent — it explicitly converts IST → UTC epoch.
 */
export function isOutageExpired(restorationTimeStr: string): boolean {
  const epoch = istToEpoch(restorationTimeStr);
  return epoch === null || epoch <= Date.now();
}

/**
 * Since Dec 2026 DHBVN leaves EXPECTED_RESTORATION_TIME blank on almost every
 * row, and keeps some never-closed outages around for weeks. An outage with no
 * restoration time counts as active only while it started within this window.
 */
export const NO_ETA_ACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function isOutageActive(row: { start_time: string; restoration_time: string }): boolean {
  if (row.restoration_time.trim()) return !isOutageExpired(row.restoration_time);
  const start = istToEpoch(row.start_time);
  return start !== null && Date.now() - start < NO_ETA_ACTIVE_WINDOW_MS;
}

/** Display text for a restoration time that may be blank upstream. */
export function restorationLabel(restorationTimeStr: string): string {
  return restorationTimeStr.trim() || 'ETA unknown';
}

/**
 * Parse an IST date string ("16-Apr-2025 10:24:00") to a UTC epoch (ms).
 * Server-timezone-independent. Returns null if unparseable.
 */
function istToEpoch(s: string): number | null {
  const [datePart, timePart] = s.trim().split(' ');
  if (!datePart || !timePart) return null;

  const [day, month, year] = datePart.split('-');
  const [hh, mm, ss] = timePart.split(':');
  if (!day || !month || !year || hh === undefined || mm === undefined) return null;

  const monthIndex = MONTHS.indexOf(month.toUpperCase());
  if (monthIndex < 0) return null;

  const istEpoch = Date.UTC(Number(year), monthIndex, Number(day), Number(hh), Number(mm), Number(ss ?? 0));
  if (isNaN(istEpoch)) return null;
  return istEpoch - 330 * 60 * 1000;
}


export function normalizeFeederName(s: string): string {
  return s.trim().replace(/\s+/g, ' ').toUpperCase();
}

// strips trailing parenthetical suffix e.g. "(U)", "(MU)", "(RURAL AP)"
export function stripFeederSuffix(s: string): string {
  return s.replace(/\s*\([^)]*\)\s*$/, '').trim();
}


const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

// Format: "16-Apr-2025 10:24:00". Built numerically to avoid relying on
// engine-specific parsing of the non-standard "2025-Apr-16" string form.
export function parseOutageDate(dateStr: string): Date | null {
  const [datePart, timePart] = dateStr.split(' ');
  if (!datePart || !timePart) return null;

  const [day, month, year] = datePart.split('-');
  const [hh, mm, ss] = timePart.split(':');
  if (!day || !month || !year || hh === undefined || mm === undefined) return null;

  const monthIdx = MONTHS.indexOf(month.toUpperCase());
  if (monthIdx < 0) return null;

  const date = new Date(
    Number(year), monthIdx, Number(day),
    Number(hh), Number(mm), Number(ss ?? 0)
  );

  if (isNaN(date.getTime())) return null;
  return date;
}


export type UrgencyLevel = 'major' | 'moderate' | 'minor';


/**
 * Determine urgency level based on time remaining until restoration.
 * major = >4h or no restoration time, moderate = 1–4h, minor = <1h
 */
export function getUrgencyLevel(restorationTimeStr: string): UrgencyLevel {
  const date = parseOutageDate(restorationTimeStr);
  if (!date) return 'major';

  const now = new Date();
  const diffMs = date.getTime() - now.getTime();

  if (diffMs <= 0) return 'major';

  const totalMinutes = Math.floor(diffMs / 60000);

  if (totalMinutes <= 60) return 'minor';
  if (totalMinutes <= 240) return 'moderate';
  return 'major';
}

/**
 * Get the CSS color class for an urgency level
 */
export function getUrgencyColor(urgency: UrgencyLevel): { text: string; bg: string; dot: string } {
  switch (urgency) {
    case 'minor':
      return {
        text: 'text-success-500',
        bg: 'bg-success-500/10',
        dot: 'bg-success-500',
      };
    case 'moderate':
      return {
        text: 'text-warning-500',
        bg: 'bg-warning-500/10',
        dot: 'bg-warning-500',
      };
    case 'major':
      return {
        text: 'text-error-500',
        bg: 'bg-error-500/10',
        dot: 'bg-error-500',
      };
  }
}

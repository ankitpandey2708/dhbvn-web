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
function isOutageExpired(restorationTimeStr: string): boolean {
  const epoch = istToEpoch(restorationTimeStr);
  return epoch === null || epoch <= Date.now();
}

/**
 * Since Dec 2026 DHBVN leaves EXPECTED_RESTORATION_TIME blank on almost every
 * row, and keeps some never-closed outages around for weeks. An outage with no
 * restoration time counts as active only while it started within this window.
 */
const NO_ETA_ACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000;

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
  const p = parseOutageDateParts(s);
  if (!p) return null;
  const istEpoch = Date.UTC(p.year, p.month, p.day, p.hh, p.mm, p.ss);
  if (isNaN(istEpoch)) return null;
  return istEpoch - 330 * 60 * 1000;
}

/** Split "16-Apr-2025 10:24:00" into numeric parts (month 0-based). Null if malformed. */
function parseOutageDateParts(s: string) {
  const [datePart, timePart] = s.trim().split(' ');
  if (!datePart || !timePart) return null;

  const [day, month, year] = datePart.split('-');
  const [hh, mm, ss] = timePart.split(':');
  if (!day || !month || !year || hh === undefined || mm === undefined) return null;

  const monthIndex = MONTHS.indexOf(month.toUpperCase());
  if (monthIndex < 0) return null;

  return {
    year: Number(year), month: monthIndex, day: Number(day),
    hh: Number(hh), mm: Number(mm), ss: Number(ss ?? 0),
  };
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
// Wall-clock Date (fields as written, in the local zone) — for display formatting only.
// For "has this passed / how long until" use istToEpoch, which is timezone-independent.
export function parseOutageDate(dateStr: string): Date | null {
  const p = parseOutageDateParts(dateStr);
  if (!p) return null;
  const date = new Date(p.year, p.month, p.day, p.hh, p.mm, p.ss);
  return isNaN(date.getTime()) ? null : date;
}


/**
 * major = >4h (or overdue), moderate = 1–4h, minor = <1h,
 * unknown = DHBVN gave no restoration time (most rows since Dec 2026).
 */
export type UrgencyLevel = 'major' | 'moderate' | 'minor' | 'unknown';

/** Display order for chips and legends. */
export const URGENCY_LEVELS: readonly UrgencyLevel[] = ['major', 'moderate', 'minor', 'unknown'];

export const URGENCY_LABEL: Record<UrgencyLevel, string> = {
  major: 'Major',
  moderate: 'Moderate',
  minor: 'Minor',
  unknown: 'No ETA',
};

/** Determine urgency level based on time remaining until restoration. */
export function getUrgencyLevel(restorationTimeStr: string): UrgencyLevel {
  if (!restorationTimeStr.trim()) return 'unknown';
  const epoch = istToEpoch(restorationTimeStr);
  if (epoch === null) return 'unknown';

  const diffMs = epoch - Date.now();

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
    case 'unknown':
      return {
        text: 'text-primary-400',
        bg: 'bg-primary-500/10',
        dot: 'bg-primary-500',
      };
  }
}

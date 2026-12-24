/**
 * Coverage window for a time-off request.
 *
 * `partialDayRule: "hours_only"` (the owner default) treats morning and
 * afternoon PTO as half-day hour windows. `"full_day"` expands those same
 * requests to the whole calendar day. Foundation for Phase 4 handoff.
 */
import { fromZonedTime } from 'date-fns-tz';
import { CALENDAR_TZ } from '../../constants/calendarTimezone';

export type PartialDay = 'full' | 'morning' | 'afternoon';
export type PartialDayRule = 'hours_only' | 'full_day';

export interface PartialDayCoverageRequest {
  startDate: string;
  endDate?: string;
  partialDay?: PartialDay | string | null;
  partialDayRule?: PartialDayRule | string | null;
}

export interface PartialDayCoverageWindow {
  start: Date;
  end: Date;
  timezone: string;
  partialDay: PartialDay;
  partialDayRule: PartialDayRule;
  coverage: 'hours' | 'full_day';
  localStart: string;
  localEnd: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PARTIAL_DAYS = new Set<PartialDay>(['full', 'morning', 'afternoon']);

/** Local clock hours used when morning/afternoon PTO is hours-only. */
export const MORNING_START = '00:00:00';
export const MORNING_END = '12:00:00';
export const AFTERNOON_START = '12:00:00';
export const AFTERNOON_END = '23:59:59.999';
export const DAY_START = '00:00:00';
export const DAY_END = '23:59:59.999';

function normalizePartialDay(value: unknown): PartialDay {
  const raw = String(value ?? 'full').trim().toLowerCase();
  return PARTIAL_DAYS.has(raw as PartialDay) ? (raw as PartialDay) : 'full';
}

function normalizeRule(value: unknown): PartialDayRule {
  return String(value ?? '').trim() === 'full_day' ? 'full_day' : 'hours_only';
}

function requireDate(value: unknown, field: string): string {
  const raw = String(value ?? '').trim();
  if (!DATE_RE.test(raw)) {
    throw new Error(`${field} must be a YYYY-MM-DD date`);
  }
  return raw;
}

function zonedInstant(date: string, time: string, timezone: string): Date {
  return fromZonedTime(`${date}T${time}`, timezone);
}

function hoursFor(
  partialDay: PartialDay,
  rule: PartialDayRule,
): { startTime: string; endTime: string; coverage: 'hours' | 'full_day' } {
  if (partialDay === 'full' || rule === 'full_day') {
    return { startTime: DAY_START, endTime: DAY_END, coverage: 'full_day' };
  }
  if (partialDay === 'morning') {
    return { startTime: MORNING_START, endTime: MORNING_END, coverage: 'hours' };
  }
  return { startTime: AFTERNOON_START, endTime: AFTERNOON_END, coverage: 'hours' };
}

export function resolvePartialDayCoverageWindow(
  request: PartialDayCoverageRequest,
  timezone: string = CALENDAR_TZ,
): PartialDayCoverageWindow {
  const tz = String(timezone || '').trim() || CALENDAR_TZ;
  const startDate = requireDate(request.startDate, 'startDate');
  const endDate = requireDate(request.endDate || request.startDate, 'endDate');
  if (endDate < startDate) {
    throw new Error('endDate must be on or after startDate');
  }

  const partialDay = normalizePartialDay(request.partialDay);
  const partialDayRule = normalizeRule(request.partialDayRule);
  const hours = hoursFor(partialDay, partialDayRule);

  const localStart = `${startDate}T${hours.startTime}`;
  const localEnd = `${endDate}T${hours.endTime}`;

  return {
    start: zonedInstant(startDate, hours.startTime, tz),
    end: zonedInstant(endDate, hours.endTime, tz),
    timezone: tz,
    partialDay,
    partialDayRule,
    coverage: hours.coverage,
    localStart,
    localEnd,
  };
}

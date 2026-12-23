// ============================================================
// AI operating hours (LabbaikWA, NgirimWA parity).
//
// The schedule is wall-clock time in an explicit timezone
// (default Asia/Jakarta), stored as jsonb on ai_configs:
//   { "mon": [["08:00", "21:00"]], "sun": [] }
// A missing day or an empty array means closed that day. A range
// whose end is earlier than its start crosses midnight
// (["22:00", "02:00"] covers late evening into the next day);
// "24:00" is accepted as an end-of-day end. Equal start/end is
// rejected — it is ambiguous between "never" and "all day", and
// the UI offers an explicit closed day instead.
// ============================================================

export const OPERATING_DAYS = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
] as const;

export type OperatingDay = (typeof OPERATING_DAYS)[number];

export type OperatingHoursSchedule = Partial<
  Record<OperatingDay, [string, string][]>
>;

export type OutsideHoursMode = 'message' | 'handoff' | 'silent';

export interface OperatingHoursConfig {
  operatingHoursEnabled?: boolean;
  operatingTimezone?: string | null;
  operatingHours?: OperatingHoursSchedule | null;
  outsideHoursMode?: OutsideHoursMode | string | null;
  outsideHoursMessage?: string | null;
}

export const DEFAULT_OPERATING_TIMEZONE = 'Asia/Jakarta';
export const OUTSIDE_HOURS_MODES: readonly OutsideHoursMode[] = [
  'message',
  'handoff',
  'silent',
];

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function parseTime(value: unknown, allowEndOfDay: boolean): number | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (allowEndOfDay && trimmed === '24:00') return 24 * 60;
  const match = TIME_RE.exec(trimmed);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export type OperatingHoursValidation =
  | { ok: true; schedule: OperatingHoursSchedule }
  | { ok: false; error: string };

/**
 * Validate and normalize a schedule coming from the settings form.
 * Unknown day keys and malformed ranges are rejected rather than
 * silently dropped — a typo must not quietly close the bot.
 */
export function validateOperatingHours(
  input: unknown,
): OperatingHoursValidation {
  if (input == null) return { ok: true, schedule: {} };
  if (typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'operating_hours must be an object keyed by day' };
  }
  const schedule: OperatingHoursSchedule = {};
  for (const [day, ranges] of Object.entries(input as Record<string, unknown>)) {
    if (!(OPERATING_DAYS as readonly string[]).includes(day)) {
      return { ok: false, error: `operating_hours has unknown day "${day}"` };
    }
    if (!Array.isArray(ranges)) {
      return { ok: false, error: `operating_hours.${day} must be an array of [start, end] ranges` };
    }
    if (ranges.length > 4) {
      return { ok: false, error: `operating_hours.${day} allows at most 4 ranges` };
    }
    const normalized: [string, string][] = [];
    for (const range of ranges) {
      if (!Array.isArray(range) || range.length !== 2) {
        return { ok: false, error: `operating_hours.${day} ranges must be [start, end] pairs` };
      }
      const start = parseTime(range[0], false);
      const end = parseTime(range[1], true);
      if (start == null || end == null) {
        return { ok: false, error: `operating_hours.${day} times must look like "08:00"` };
      }
      if (start === end) {
        return {
          ok: false,
          error: `operating_hours.${day} range start and end must differ; use an empty day for closed`,
        };
      }
      normalized.push([
        String(range[0]).trim(),
        String(range[1]).trim(),
      ]);
    }
    schedule[day as OperatingDay] = normalized;
  }
  return { ok: true, schedule };
}

export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

const WEEKDAY_TO_DAY: Record<string, OperatingDay> = {
  Mon: 'mon',
  Tue: 'tue',
  Wed: 'wed',
  Thu: 'thu',
  Fri: 'fri',
  Sat: 'sat',
  Sun: 'sun',
};

function previousDay(day: OperatingDay): OperatingDay {
  const index = OPERATING_DAYS.indexOf(day);
  return OPERATING_DAYS[(index + OPERATING_DAYS.length - 1) % OPERATING_DAYS.length];
}

/** Wall-clock day + minutes-since-midnight of `now` in `timezone`. */
export function zonedDayAndMinutes(
  now: Date,
  timezone: string,
): { day: OperatingDay; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const day = WEEKDAY_TO_DAY[get('weekday')] ?? 'mon';
  const minutes = (Number(get('hour')) % 24) * 60 + Number(get('minute'));
  return { day, minutes };
}

function rangeCovers(
  ranges: [string, string][] | undefined,
  minutes: number,
  part: 'same-day' | 'overnight-tail',
): boolean {
  for (const [rawStart, rawEnd] of ranges ?? []) {
    const start = parseTime(rawStart, false);
    const end = parseTime(rawEnd, true);
    if (start == null || end == null || start === end) continue;
    if (part === 'same-day') {
      // Normal range covers [start, end). An overnight range covers
      // [start, midnight) on its starting day.
      if (end > start ? minutes >= start && minutes < end : minutes >= start) {
        return true;
      }
    } else if (end < start && minutes < end) {
      // Tail of yesterday's overnight range.
      return true;
    }
  }
  return false;
}

/**
 * True when the AI may answer at `now`. Disabled operating hours
 * always allow replies (the pre-existing behaviour). An invalid
 * stored schedule/timezone fails open with the master auto-reply
 * switch still in charge, rather than silencing the bot forever
 * because of one bad row — validation at save time is the gate.
 */
export function isWithinOperatingHours(
  config: OperatingHoursConfig,
  now: Date = new Date(),
): boolean {
  if (!config.operatingHoursEnabled) return true;
  const timezone = config.operatingTimezone?.trim() || DEFAULT_OPERATING_TIMEZONE;
  if (!isValidTimezone(timezone)) return true;
  const validated = validateOperatingHours(config.operatingHours ?? {});
  if (!validated.ok) return true;
  const { day, minutes } = zonedDayAndMinutes(now, timezone);
  if (rangeCovers(validated.schedule[day], minutes, 'same-day')) return true;
  return rangeCovers(validated.schedule[previousDay(day)], minutes, 'overnight-tail');
}

export function outsideHoursMode(
  config: OperatingHoursConfig,
): OutsideHoursMode {
  const mode = config.outsideHoursMode;
  return mode === 'handoff' || mode === 'silent' ? mode : 'message';
}

import { describe, expect, it } from 'vitest';
import {
  isWithinOperatingHours,
  outsideHoursMode,
  validateOperatingHours,
  zonedDayAndMinutes,
} from './operating-hours';

// 2026-12-23 is a Wednesday. Asia/Jakarta is UTC+7 year-round.
const wed = (utcHour: number, minute = 0) =>
  new Date(Date.UTC(2026, 11, 23, utcHour, minute));

const base = {
  operatingHoursEnabled: true,
  operatingTimezone: 'Asia/Jakarta',
  operatingHours: { wed: [['08:00', '21:00']] as [string, string][] },
};

describe('validateOperatingHours', () => {
  it('accepts a normal schedule and closed days', () => {
    const result = validateOperatingHours({
      mon: [['08:00', '12:00'], ['13:00', '21:00']],
      sun: [],
    });
    expect(result.ok).toBe(true);
  });

  it('rejects unknown days, malformed times, and equal start/end', () => {
    expect(validateOperatingHours({ funday: [] }).ok).toBe(false);
    expect(validateOperatingHours({ mon: [['8am', '21:00']] }).ok).toBe(false);
    expect(validateOperatingHours({ mon: [['08:00', '08:00']] }).ok).toBe(false);
    expect(validateOperatingHours({ mon: '08:00-21:00' }).ok).toBe(false);
  });

  it('accepts overnight ranges and 24:00 as an end', () => {
    expect(validateOperatingHours({ fri: [['22:00', '02:00']] }).ok).toBe(true);
    expect(validateOperatingHours({ fri: [['08:00', '24:00']] }).ok).toBe(true);
    expect(validateOperatingHours({ fri: [['24:00', '23:00']] }).ok).toBe(false);
  });
});

describe('isWithinOperatingHours', () => {
  it('allows replies when operating hours are disabled', () => {
    expect(
      isWithinOperatingHours({ operatingHoursEnabled: false }, wed(20)),
    ).toBe(true);
  });

  it('uses Asia/Jakarta wall time, not UTC', () => {
    // 02:00 UTC = 09:00 Jakarta (inside), 15:00 UTC = 22:00 Jakarta (outside).
    expect(isWithinOperatingHours(base, wed(2))).toBe(true);
    expect(isWithinOperatingHours(base, wed(15))).toBe(false);
    expect(zonedDayAndMinutes(wed(2), 'Asia/Jakarta')).toEqual({
      day: 'wed',
      minutes: 9 * 60,
    });
  });

  it('treats the end as exclusive and closed days as outside', () => {
    // 14:00 UTC = 21:00 Jakarta, exactly the end.
    expect(isWithinOperatingHours(base, wed(14))).toBe(false);
    // Thursday has no schedule.
    expect(
      isWithinOperatingHours(base, new Date(Date.UTC(2026, 11, 24, 2))),
    ).toBe(false);
  });

  it('covers overnight ranges into the next day', () => {
    const config = {
      operatingHoursEnabled: true,
      operatingTimezone: 'Asia/Jakarta',
      operatingHours: { wed: [['22:00', '02:00']] as [string, string][] },
    };
    // Wed 23:00 Jakarta = 16:00 UTC Wed.
    expect(isWithinOperatingHours(config, wed(16))).toBe(true);
    // Thu 01:00 Jakarta = 18:00 UTC Wed (tail of Wednesday's range).
    expect(isWithinOperatingHours(config, wed(18))).toBe(true);
    // Thu 03:00 Jakarta = 20:00 UTC Wed.
    expect(isWithinOperatingHours(config, wed(20))).toBe(false);
    // Wed 21:00 Jakarta = 14:00 UTC Wed, before the range starts.
    expect(isWithinOperatingHours(config, wed(14))).toBe(false);
  });

  it('fails open on an invalid stored timezone or schedule', () => {
    expect(
      isWithinOperatingHours(
        { ...base, operatingTimezone: 'Not/AZone' },
        wed(20),
      ),
    ).toBe(true);
    expect(
      isWithinOperatingHours(
        { ...base, operatingHours: { wed: [['bad', '21:00']] } as never },
        wed(20),
      ),
    ).toBe(true);
  });
});

describe('outsideHoursMode', () => {
  it('defaults to message and passes through known modes', () => {
    expect(outsideHoursMode({})).toBe('message');
    expect(outsideHoursMode({ outsideHoursMode: 'handoff' })).toBe('handoff');
    expect(outsideHoursMode({ outsideHoursMode: 'silent' })).toBe('silent');
    expect(outsideHoursMode({ outsideHoursMode: 'bogus' })).toBe('message');
  });
});

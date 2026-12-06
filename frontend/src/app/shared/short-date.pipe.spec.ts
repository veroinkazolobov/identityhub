import { TestBed } from '@angular/core/testing';
import { shortDate, ShortDatePipe } from './short-date.pipe';

// Local times, so the expectations hold in any time zone. Angular's 'medium'
// format (CLDR) puts a narrow no-break space (U+202F) before AM/PM.
const NOW = new Date(2026, 11, 3, 15, 0);

describe('shortDate', () => {
  it('shows month, day and time for a date in the current year', () => {
    const value = new Date(2026, 11, 3, 13, 15).toISOString();
    expect(shortDate(value, 'en-US', 'short', NOW)).toBe('Dec 3, 1:15 PM');
  });

  it('shows month, day and year for an earlier year', () => {
    const value = new Date(2025, 0, 9, 8, 5).toISOString();
    expect(shortDate(value, 'en-US', 'short', NOW)).toBe('Jan 9, 2025');
  });

  it("'full' gives the complete timestamp, year included", () => {
    const value = new Date(2026, 11, 3, 13, 15, 42).toISOString();
    expect(shortDate(value, 'en-US', 'full', NOW)).toBe('Dec 3, 2026, 1:15:42\u202fPM');
  });

  it('accepts a Date', () => {
    expect(shortDate(new Date(2026, 4, 1, 0, 0), 'en-US', 'short', NOW)).toBe('May 1, 12:00 AM');
  });

  it('gives an empty string for missing or invalid input', () => {
    expect(shortDate(null, 'en-US')).toBe('');
    expect(shortDate(undefined, 'en-US')).toBe('');
    expect(shortDate('', 'en-US')).toBe('');
    expect(shortDate('not a date', 'en-US')).toBe('');
  });
});

describe('ShortDatePipe', () => {
  it('formats with the app locale', () => {
    const pipe = TestBed.runInInjectionContext(() => new ShortDatePipe());
    const value = new Date(2019, 6, 4, 9, 30).toISOString();
    expect(pipe.transform(value)).toBe('Jul 4, 2019');
    expect(pipe.transform(value, 'full')).toBe('Jul 4, 2019, 9:30:00\u202fAM');
  });
});

import { formatDate } from '@angular/common';
import { inject, LOCALE_ID, Pipe, PipeTransform } from '@angular/core';

/**
 * A compact date for tables and summaries: "Dec 3, 1:15 PM" in the current
 * year, "Dec 3, 2025" otherwise. With 'full' it gives the complete timestamp
 * ("Dec 3, 2026, 1:15:00 PM"), meant for a title tooltip next to the short form.
 * Times are shown in the browser's time zone. Missing or invalid input gives ''.
 */
export function shortDate(
  value: string | Date | null | undefined,
  locale: string,
  style: 'short' | 'full' = 'short',
  now: Date = new Date(),
): string {
  if (value == null || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  if (style === 'full') return formatDate(date, 'medium', locale);
  const sameYear = date.getFullYear() === now.getFullYear();
  return formatDate(date, sameYear ? 'MMM d, h:mm a' : 'MMM d, y', locale);
}

@Pipe({ name: 'shortDate' })
export class ShortDatePipe implements PipeTransform {
  private readonly locale = inject(LOCALE_ID);

  transform(value: string | Date | null | undefined, style: 'short' | 'full' = 'short'): string {
    return shortDate(value, this.locale, style);
  }
}

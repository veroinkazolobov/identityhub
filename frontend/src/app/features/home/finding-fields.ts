import type { AbstractControl, ValidationErrors } from '@angular/forms';

// The backend's rules for a new finding (backend/src/findings/finding.schema.ts),
// checked here so the form says what is wrong before anything is sent. The
// two patterns are copied from there. Like the backend, they apply to the
// trimmed value; the length limits are the inputs' maxlength attributes.

/** No control characters at all: Jira's summary is one line. */
export const SINGLE_LINE = /^\P{Cc}*$/u;
/** Line breaks and tabs are fine; other control characters are not. */
export const TEXT = /^(?:\P{Cc}|[\t\n\r])*$/u;

const trimmed = (control: AbstractControl<string | null>) => (control.value ?? '').trim();

/** Required, where whitespace alone counts as empty. */
export function requiredText(control: AbstractControl<string | null>): ValidationErrors | null {
  return trimmed(control) === '' ? { required: true } : null;
}

export function singleLine(control: AbstractControl<string | null>): ValidationErrors | null {
  return SINGLE_LINE.test(trimmed(control)) ? null : { controlCharacters: true };
}

export function plainText(control: AbstractControl<string | null>): ValidationErrors | null {
  return TEXT.test(trimmed(control)) ? null : { controlCharacters: true };
}

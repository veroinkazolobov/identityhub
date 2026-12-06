import type { AbstractControl, ValidationErrors } from '@angular/forms';

/**
 * The pattern the backend's `z.email()` uses: Zod 4.6.7's default email regex,
 * copied verbatim from zod/v4/core/regexes.js (`email`, "Practical email
 * validation"). Copied rather than written here, so the browser accepts exactly
 * the addresses the sign-in endpoint accepts. If the backend's Zod version
 * changes, compare this with its `regexes.email` again.
 */
export const BACKEND_EMAIL_PATTERN =
  /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

/** The backend's limit, checked after trimming. */
export const EMAIL_MAX_LENGTH = 254;

/**
 * The sign-in email as the backend checks it (backend/src/auth/login.schema.ts):
 * trim, then at most 254 characters, then the pattern. Lower-casing, which the
 * backend also does, changes nothing here: the pattern ignores case.
 *
 * Errors: `required` (empty after trimming), `maxlength`, `email`.
 */
export function loginEmailValidator(control: AbstractControl<string>): ValidationErrors | null {
  const value = (control.value ?? '').trim();
  if (value === '') return { required: true };
  if (value.length > EMAIL_MAX_LENGTH) return { maxlength: { requiredLength: EMAIL_MAX_LENGTH } };
  if (!BACKEND_EMAIL_PATTERN.test(value)) return { email: true };
  return null;
}

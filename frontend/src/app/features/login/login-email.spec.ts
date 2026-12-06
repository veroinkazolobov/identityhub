import { FormControl } from '@angular/forms';
import { BACKEND_EMAIL_PATTERN, loginEmailValidator } from './login-email';

const check = (value: string) => loginEmailValidator(new FormControl(value, { nonNullable: true }));

// The same inputs were checked against the backend's real loginSchema (Zod),
// with the same results: see the Phase 2b report.
describe('loginEmailValidator (matches the backend login schema)', () => {
  it.each([
    'alice@acme.test',
    'Alice.Anders@Acme.COM',
    'first.last+tag@sub.example.co',
    "o'brien@example.org",
    '  alice@acme.test  ',
    '\talice@acme.test\n',
  ])('accepts %j', (value) => {
    expect(check(value)).toBeNull();
  });

  it.each(['', '   ', '\t\n'])('empty after trimming %j: required', (value) => {
    expect(check(value)).toEqual({ required: true });
  });

  it.each([
    'name@company', // no domain suffix
    'localhost@localhost',
    'alice@acme.t', // one-letter suffix
    'alice', // no @
    '@acme.test', // no local part
    'alice@', // no domain
    'alice@@acme.test',
    'alice@acme..test',
    'alice@.acme.test',
    'alice@-acme.test',
    '.alice@acme.test',
    'alice.@acme.test',
    'al..ice@acme.test',
    'alice smith@acme.test',
    'alice@acme.test.',
    'alice@acme_corp.test',
    'alice@acme.c0m',
    'alice@[127.0.0.1]',
    '"alice"@acme.test',
    'ålice@acme.test',
    'alice@acme.test, bob@acme.test',
  ])('rejects %j', (value) => {
    expect(check(value)).toEqual({ email: true });
  });

  it('allows 254 characters after trimming, not 255', () => {
    const at254 = `${'a'.repeat(244)}@acme.test`;
    expect(at254).toHaveLength(254);
    expect(check(`  ${at254}  `)).toBeNull();
    expect(check(`b${at254}`)).toEqual({ maxlength: { requiredLength: 254 } });
  });

  it('is the regex Zod 4.6.7 uses for z.email()', () => {
    expect(BACKEND_EMAIL_PATTERN.source).toBe(
      "^(?:[A-Za-z0-9_'+\\-]+\\.)*[A-Za-z0-9_'+\\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\\-]*\\.)+[A-Za-z]{2,}$",
    );
    expect(BACKEND_EMAIL_PATTERN.flags).toBe('');
  });
});

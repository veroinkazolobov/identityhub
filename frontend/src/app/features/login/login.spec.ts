import { HttpErrorResponse } from '@angular/common/http';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { Login, loginErrorMessage } from './login';

describe('Login', () => {
  const login = vi.fn();
  let fixture: ComponentFixture<Login>;
  let navigateByUrl: ReturnType<typeof vi.spyOn>;

  async function setup(returnUrl: string | null = null) {
    login.mockReset();
    TestBed.configureTestingModule({
      imports: [Login],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { login } },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { queryParamMap: convertToParamMap(returnUrl ? { returnUrl } : {}) },
          },
        },
      ],
    });
    navigateByUrl = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    fixture = TestBed.createComponent(Login);
    fixture.autoDetectChanges();
    await fixture.whenStable();
  }

  const el = () => fixture.nativeElement as HTMLElement;
  const input = (id: 'email' | 'password') => el().querySelector<HTMLInputElement>(`#${id}`)!;
  const type = async (id: 'email' | 'password', value: string) => {
    input(id).value = value;
    input(id).dispatchEvent(new Event('input'));
    await fixture.whenStable();
  };
  const leave = async (id: 'email' | 'password') => {
    input(id).dispatchEvent(new Event('blur'));
    await fixture.whenStable();
  };
  const submit = async () => {
    el().querySelector('form')!.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
  };
  const alerts = () =>
    [...el().querySelectorAll('[role="alert"]')].map((a) => a.textContent!.trim());
  const fieldErrors = () =>
    [...el().querySelectorAll('.field-error')].map((e) => e.textContent!.trim());
  const failWith = async (status: number) => {
    login.mockRejectedValue(new HttpErrorResponse({ status }));
    await type('email', 'alice@acme.test');
    await type('password', 'wrong');
    await submit();
  };

  it('signs in with the trimmed email and returns to the requested in-app page', async () => {
    await setup('/tickets');
    login.mockResolvedValue({});
    await type('email', '  alice@acme.test ');
    await type('password', ' secret ');
    await submit();
    expect(login).toHaveBeenCalledWith('alice@acme.test', ' secret ');
    expect(navigateByUrl).toHaveBeenCalledWith('/tickets');
  });

  it('never follows an external return URL', async () => {
    await setup('//evil.example');
    login.mockResolvedValue({});
    await type('email', 'alice@acme.test');
    await type('password', 'secret');
    await submit();
    expect(navigateByUrl).toHaveBeenCalledWith('/');
  });

  it('pressing the mouse on Sign in keeps focus in the field, so no error moves the button', async () => {
    await setup();
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    el().querySelector('button[type="submit"]')!.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });

  it('shows no errors before the user interacts', async () => {
    await setup();
    expect(fieldErrors()).toEqual([]);
    expect(alerts()).toEqual([]);
    expect(input('email').getAttribute('aria-invalid')).toBeNull();
  });

  describe('field validation', () => {
    it('an empty form: one message per field, focus on the email, no request', async () => {
      await setup();
      await submit();
      expect(login).not.toHaveBeenCalled();
      expect(fieldErrors()).toEqual(['Enter your email address.', 'Enter your password.']);
      expect(document.activeElement).toBe(input('email'));
      for (const id of ['email', 'password'] as const) {
        expect(input(id).getAttribute('aria-invalid')).toBe('true');
        const describedBy = input(id).getAttribute('aria-describedby')!;
        expect(el().querySelector(`#${describedBy}`)?.classList).toContain('field-error');
      }
    });

    it('a malformed email has its own message; focus goes to the first invalid field', async () => {
      await setup();
      await type('email', 'name@company');
      await submit();
      expect(fieldErrors()).toEqual([
        'Enter a valid email address, like name@company.com.',
        'Enter your password.',
      ]);
      await type('password', 'secret');
      await type('email', 'name@company.com');
      await type('email', 'name@company');
      await submit();
      expect(fieldErrors()).toEqual(['Enter a valid email address, like name@company.com.']);
      expect(document.activeElement).toBe(input('email'));
    });

    it('only the password missing: focus goes to the password', async () => {
      await setup();
      await type('email', 'alice@acme.test');
      await submit();
      expect(fieldErrors()).toEqual(['Enter your password.']);
      expect(document.activeElement).toBe(input('password'));
    });

    it('appears after leaving a field, and disappears as soon as the value is valid', async () => {
      await setup();
      await type('email', 'alice');
      expect(fieldErrors()).toEqual([]);
      await leave('email');
      expect(fieldErrors()).toEqual(['Enter a valid email address, like name@company.com.']);
      await type('email', 'alice@acme.test');
      expect(fieldErrors()).toEqual([]);
      expect(input('email').getAttribute('aria-invalid')).toBeNull();
      expect(input('email').getAttribute('aria-describedby')).toBeNull();
    });
  });

  describe('server errors', () => {
    it('wrong credentials: one generic alert, password cleared and focused, no field errors', async () => {
      await setup();
      await failWith(401);
      expect(alerts()).toEqual(['Invalid email or password.']);
      expect(fieldErrors()).toEqual([]);
      expect(input('password').value).toBe('');
      expect(document.activeElement).toBe(input('password'));
      expect(navigateByUrl).not.toHaveBeenCalled();
    });

    it('editing the email clears it', async () => {
      await setup();
      await failWith(401);
      await type('email', 'alice@acme.tes');
      expect(alerts()).toEqual([]);
    });

    it('typing a new password clears it', async () => {
      await setup();
      await failWith(429);
      expect(alerts()).toEqual([
        'Too many sign-in attempts. Please wait a few minutes and try again.',
      ]);
      await type('password', 'n');
      expect(alerts()).toEqual([]);
    });

    it('leaving the cleared password field does not add a field error next to it', async () => {
      await setup();
      await failWith(401);
      await leave('password');
      expect(alerts()).toEqual(['Invalid email or password.']);
      expect(fieldErrors()).toEqual([]);
      expect(input('password').getAttribute('aria-invalid')).toBeNull();
    });

    it('an invalid attempt replaces it with the field error, never both', async () => {
      await setup();
      await failWith(401);
      await submit(); // password is now empty
      expect(login).toHaveBeenCalledTimes(1);
      expect(alerts()).toEqual([]);
      expect(fieldErrors()).toEqual(['Enter your password.']);
    });

    it('a new attempt clears it while it is sent, and shows the new answer only', async () => {
      await setup();
      await failWith(401);
      let finish!: (v: unknown) => void;
      login.mockReturnValue(new Promise((r) => (finish = r)));
      await type('password', 'right');
      el().querySelector('form')!.dispatchEvent(new Event('submit'));
      await fixture.whenStable();
      expect(alerts()).toEqual([]);
      expect(el().querySelector('button')!.disabled).toBe(true);
      finish({});
      await fixture.whenStable();
      expect(navigateByUrl).toHaveBeenCalledWith('/');
    });
  });
});

describe('loginErrorMessage', () => {
  it.each([
    [401, 'Invalid email or password.'],
    [400, 'Enter a valid email address and password.'],
    [429, 'Too many sign-in attempts. Please wait a few minutes and try again.'],
    [403, 'Sign-in failed. Please try again.'],
    [0, 'Sign-in failed. Please try again.'],
  ])('maps status %s', (status, message) => {
    expect(loginErrorMessage(new HttpErrorResponse({ status }))).toBe(message);
  });
});

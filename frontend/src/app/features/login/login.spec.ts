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
    await fixture.whenStable();
  }

  const el = () => fixture.nativeElement as HTMLElement;
  const type = (selector: string, value: string) => {
    const input = el().querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const submit = async () => {
    el().querySelector('form')!.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
  };

  it('signs in and returns to the requested in-app page', async () => {
    await setup('/tickets');
    login.mockResolvedValue({});
    type('#email', 'alice@acme.test');
    type('#password', 'secret');
    await submit();
    expect(login).toHaveBeenCalledWith('alice@acme.test', 'secret');
    expect(navigateByUrl).toHaveBeenCalledWith('/tickets');
  });

  it('never follows an external return URL', async () => {
    await setup('//evil.example');
    login.mockResolvedValue({});
    type('#email', 'alice@acme.test');
    type('#password', 'secret');
    await submit();
    expect(navigateByUrl).toHaveBeenCalledWith('/');
  });

  it('shows the generic error for wrong credentials and clears the password', async () => {
    await setup();
    login.mockRejectedValue(new HttpErrorResponse({ status: 401 }));
    type('#email', 'alice@acme.test');
    type('#password', 'wrong');
    await submit();
    expect(el().querySelector('[role="alert"]')?.textContent).toContain(
      'Invalid email or password.',
    );
    expect(el().querySelector<HTMLInputElement>('#password')!.value).toBe('');
    expect(navigateByUrl).not.toHaveBeenCalled();
  });

  it('does not call the API with an invalid form', async () => {
    await setup();
    type('#email', 'not-an-email');
    await submit();
    expect(login).not.toHaveBeenCalled();
    expect(el().querySelectorAll('.field-error')).toHaveLength(2);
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

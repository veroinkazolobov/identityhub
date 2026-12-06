import { HttpErrorResponse } from '@angular/common/http';
import { Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { safeReturnUrl } from '../../core/auth/auth.guards';
import { AuthService } from '../../core/auth/auth.service';
import { loginEmailValidator } from './login-email';

/** The message for a failed sign-in; never says whether the email exists. */
export function loginErrorMessage(error: unknown): string {
  const status = error instanceof HttpErrorResponse ? error.status : 0;
  switch (status) {
    case 401:
      return 'Invalid email or password.';
    case 400:
      return 'Enter a valid email address and password.';
    case 429:
      return 'Too many sign-in attempts. Please wait a few minutes and try again.';
    default:
      return 'Sign-in failed. Please try again.';
  }
}

@Component({
  selector: 'app-login',
  imports: [ReactiveFormsModule],
  templateUrl: './login.html',
  styleUrl: './login.scss',
})
export class Login {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly emailInput = viewChild.required<ElementRef<HTMLInputElement>>('emailInput');
  private readonly passwordInput =
    viewChild.required<ElementRef<HTMLInputElement>>('passwordInput');

  protected readonly form = inject(NonNullableFormBuilder).group({
    email: ['', [loginEmailValidator]],
    password: ['', [Validators.required, Validators.maxLength(1024)]],
  });
  protected readonly submitting = signal(false);
  /** The server's answer to the last attempt. Never shown together with field errors. */
  protected readonly authError = signal<string | null>(null);

  constructor() {
    // Editing either field makes the last server answer stale.
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.authError.set(null));
  }

  /**
   * A field's error message, once the user has left the field or tried to sign
   * in. None while the server's answer is shown: the two never appear together.
   * (Leaving the cleared password field after a failed attempt would otherwise
   * add "Enter your password." under "Invalid email or password.")
   */
  protected fieldError(name: 'email' | 'password'): string | null {
    const control = this.form.controls[name];
    if (this.authError() || !control.touched || !control.errors) return null;
    const errors = control.errors;
    if (name === 'email') {
      return errors['required']
        ? 'Enter your email address.'
        : 'Enter a valid email address, like name@company.com.';
    }
    return errors['required']
      ? 'Enter your password.'
      : 'Passwords are at most 1,024 characters long.';
  }

  protected async submit(): Promise<void> {
    if (this.submitting()) return;
    this.authError.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      const first = this.form.controls.email.invalid ? this.emailInput() : this.passwordInput();
      first.nativeElement.focus();
      return;
    }
    this.submitting.set(true);
    const { email, password } = this.form.getRawValue();
    try {
      await this.auth.login(email.trim(), password);
      const returnUrl = safeReturnUrl(this.route.snapshot.queryParamMap.get('returnUrl'));
      await this.router.navigateByUrl(returnUrl);
    } catch (error) {
      this.authError.set(loginErrorMessage(error));
      // Without emitting: a value change would clear the message just set.
      // reset() also makes the field untouched, so no "Enter your password."
      // appears next to the server's message.
      this.form.controls.password.reset('', { emitEvent: false });
      this.passwordInput().nativeElement.focus();
    } finally {
      this.submitting.set(false);
    }
  }
}

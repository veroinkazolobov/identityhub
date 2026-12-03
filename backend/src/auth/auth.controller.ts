import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  CurrentUser,
  Public,
  SessionService,
  SignInService,
} from '@nestjs/authentication';
import type { Response } from 'express';
import { SkipThrottle, ThrottlerGuard } from '@nestjs/throttler';
import type { AuthUser } from './auth-user';
import { AuthService } from './auth.service';
import { type LoginBody, loginSchema } from './login.schema';

/** What clients see of the signed-in user: never the hash or the session. */
const toView = ({ id, email, displayName, organization }: AuthUser) => ({
  user: { id, email, displayName },
  organization,
});

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly signInService: SignInService,
    private readonly sessions: SessionService,
  ) {}

  /**
   * 200 with the user and organization, and the session cookie. One generic
   * 401 for any wrong email or password; 400 for an invalid body; 429 over the
   * login limits; 403 when posted from another site (login CSRF).
   */
  @Public()
  @UseGuards(ThrottlerGuard)
  @SkipThrottle({ default: true })
  @Post('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async login(@Body({ schema: loginSchema }) body: LoginBody) {
    const user = await this.auth.verifyCredentials(body.email, body.password);
    if (!user) throw new UnauthorizedException('Invalid email or password');
    await this.signInService.signIn(user.id, { method: 'password' });
    return toView(user);
  }

  /**
   * Always 204. Public at the guard level so a missing or expired session
   * still gets its cookie cleared; CSRF protection still applies (POST).
   */
  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Res({ passthrough: true }) res: Response): Promise<void> {
    // signOut() deletes the session and clears a well-formed cookie. It treats a
    // malformed one as no cookie, so clear it here too: logout always clears.
    if (!(await this.signInService.signOut())) {
      res.append('Set-Cookie', this.sessions.clearCookie());
    }
  }

  /** The signed-in user (401 without a valid session). */
  @Get('me')
  @Header('Cache-Control', 'no-store')
  me(@CurrentUser() user: AuthUser) {
    return toView(user);
  }
}

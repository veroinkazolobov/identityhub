/** The signed-in user as every handler sees it. Never carries the password hash. */
export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  organizationId: string;
  organization: { id: string; name: string; slug: string };
}

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: AuthUser;
    sessionExtra: { user: AuthUser };
  }
}

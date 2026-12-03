/** The signed-in user and their organization, as the API returns them. */
export interface AuthSession {
  user: { id: string; email: string; displayName: string };
  organization: { id: string; name: string; slug: string };
}

import { AuthenticationRegistry } from '@nestjs/authentication';
import { SessionAuth } from './session-auth.provider';

describe('SessionAuth', () => {
  it('signs in the user the store joined, and ends the session without one', () => {
    const registry = { registerProvider: jest.fn() };
    const provider = new SessionAuth(
      registry as unknown as AuthenticationRegistry,
    );
    expect(registry.registerProvider).toHaveBeenCalledWith(provider);
    const user = {
      id: 'u',
      email: 'e',
      displayName: 'd',
      organizationId: 'o',
      organization: { id: 'o', name: 'n', slug: 's' },
    };
    const validate = (s: object) =>
      (provider as unknown as { validate(s: object): unknown }).validate(s);
    expect(validate({ extra: { user } })).toBe(user);
    expect(validate({})).toBeNull();
  });
});

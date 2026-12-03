import * as password from '../common/crypto/password';
import type { PrismaService } from '../database/prisma.service';
import { AuthService } from './auth.service';

jest.setTimeout(20_000);

describe('AuthService.verifyCredentials', () => {
  const organization = { id: 'org-1', name: 'Acme Corp', slug: 'acme' };
  let storedHash: string;
  let findUnique: jest.Mock;
  let service: AuthService;

  beforeAll(async () => {
    storedHash = await password.hashPassword('correct-password');
  });

  beforeEach(() => {
    findUnique = jest.fn();
    service = new AuthService({
      user: { findUnique },
    } as unknown as PrismaService);
  });

  afterEach(() => jest.restoreAllMocks());

  const alice = () => ({
    id: 'user-1',
    email: 'alice@acme.test',
    displayName: 'Alice Anders',
    organizationId: organization.id,
    passwordHash: storedHash,
    organization,
  });

  it('returns the user without the password hash for the right password', async () => {
    findUnique.mockResolvedValue(alice());
    const user = await service.verifyCredentials(
      'alice@acme.test',
      'correct-password',
    );
    expect(user).toEqual({
      id: 'user-1',
      email: 'alice@acme.test',
      displayName: 'Alice Anders',
      organizationId: organization.id,
      organization,
    });
    expect(user).not.toHaveProperty('passwordHash');
  });

  it('returns null for a wrong password', async () => {
    findUnique.mockResolvedValue(alice());
    await expect(
      service.verifyCredentials('alice@acme.test', 'wrong-password'),
    ).resolves.toBeNull();
  });

  it('still runs a full scrypt check for an unknown email (no timing shortcut)', async () => {
    findUnique.mockResolvedValue(null);
    const verify = jest.spyOn(password, 'verifyPassword');
    await expect(
      service.verifyCredentials('nobody@acme.test', 'any-password'),
    ).resolves.toBeNull();
    expect(verify).toHaveBeenCalledTimes(1);
    const [, hashUsed] = verify.mock.calls[0];
    expect(hashUsed).toMatch(/^scrypt\$17\$8\$1\$/);
  });

  it('computes the dummy hash once and reuses it', async () => {
    findUnique.mockResolvedValue(null);
    const hash = jest.spyOn(password, 'hashPassword');
    await service.verifyCredentials('a@acme.test', 'x');
    await service.verifyCredentials('b@acme.test', 'y');
    expect(hash).toHaveBeenCalledTimes(1);
  });

  it('looks the user up by the email it is given (normalized by the schema)', async () => {
    findUnique.mockResolvedValue(null);
    await service.verifyCredentials('alice@acme.test', 'x');
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: 'alice@acme.test' } }),
    );
  });
});

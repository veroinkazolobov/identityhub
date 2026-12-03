import { ConfigModule } from '@nestjs/config';
import { frontendOrigin } from './app-url';
import { envSchema, JIRA_OAUTH_VARIABLES } from './env.schema';

// A well-formed but fake key: 32 bytes in base64.
const KEY = Buffer.alloc(32, 7).toString('base64');
const JIRA = {
  JIRA_CLIENT_ID: 'client-id',
  JIRA_CLIENT_SECRET: 'super-secret-value',
  JIRA_TOKEN_ENCRYPTION_KEY: KEY,
};

const issuesOf = (input: Record<string, string>) => {
  const result = envSchema.safeParse(input);
  return result.success
    ? []
    : result.error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
      }));
};

describe('env schema: Jira OAuth variables', () => {
  it('accepts none of them (Jira not configured)', () => {
    const env = envSchema.parse({});
    for (const key of JIRA_OAUTH_VARIABLES) {
      expect(env[key]).toBeUndefined();
    }
  });

  it('treats empty values (KEY= in .env) as unset', () => {
    const env = envSchema.parse({
      JIRA_CLIENT_ID: '',
      JIRA_CLIENT_SECRET: '',
      JIRA_TOKEN_ENCRYPTION_KEY: '',
      FRONTEND_URL: '',
    });
    expect(env.JIRA_CLIENT_ID).toBeUndefined();
    expect(env.FRONTEND_URL).toBeUndefined();
  });

  it('accepts all three', () => {
    expect(envSchema.parse(JIRA)).toMatchObject(JIRA);
  });

  it.each(JIRA_OAUTH_VARIABLES)('rejects a partial set without %s', (key) => {
    const issues = issuesOf({ ...JIRA, [key]: '' });
    expect(issues).toEqual([
      {
        path: key,
        message: expect.stringContaining('set all three, or none') as string,
      },
    ]);
  });

  it('names every missing variable when only one is set', () => {
    const issues = issuesOf({ JIRA_CLIENT_ID: 'client-id' });
    expect(issues.map((i) => i.path)).toEqual([
      'JIRA_CLIENT_SECRET',
      'JIRA_TOKEN_ENCRYPTION_KEY',
    ]);
  });

  it.each([
    ['too short', Buffer.alloc(16, 1).toString('base64')],
    ['too long', Buffer.alloc(48, 1).toString('base64')],
    ['hex instead of base64', 'ab'.repeat(32)],
    ['not base64', `${'!'.repeat(43)}=`],
  ])('rejects an encryption key that is %s', (_label, key) => {
    const issues = issuesOf({ ...JIRA, JIRA_TOKEN_ENCRYPTION_KEY: key });
    expect(issues).toEqual([
      {
        path: 'JIRA_TOKEN_ENCRYPTION_KEY',
        message: expect.stringContaining('32 random bytes') as string,
      },
    ]);
  });

  it('never puts a rejected secret into the startup error', async () => {
    const badKey = `${'s'.repeat(40)}-bad`;
    const saved = { ...process.env };
    Object.assign(process.env, {
      JIRA_CLIENT_ID: 'client-id',
      JIRA_CLIENT_SECRET: 'super-secret-value',
      JIRA_TOKEN_ENCRYPTION_KEY: badKey,
    });
    try {
      const error = await ConfigModule.forRoot({
        ignoreEnvFile: true,
        validationSchema: envSchema,
      }).then(
        () => undefined,
        (e: unknown) => e as Error,
      );
      expect(error?.message).toContain('JIRA_TOKEN_ENCRYPTION_KEY');
      expect(error?.message).not.toContain(badKey);
      expect(error?.message).not.toContain('super-secret-value');
    } finally {
      process.env = saved;
    }
  });
});

describe('env schema: FRONTEND_URL', () => {
  it.each([
    ['http://localhost:4200', 'http://localhost:4200'],
    ['http://localhost:4200/', 'http://localhost:4200'],
    ['https://identityhub.example.com', 'https://identityhub.example.com'],
  ])('accepts the origin %s', (value, expected) => {
    expect(envSchema.parse({ FRONTEND_URL: value }).FRONTEND_URL).toBe(
      expected,
    );
  });

  it.each([
    ['a path', 'http://localhost:4200/app'],
    ['a query', 'http://localhost:4200/?next=x'],
    ['a fragment', 'http://localhost:4200/#x'],
    ['credentials', 'http://user:pass@localhost:4200'],
    ['another scheme', 'javascript:alert(1)'],
    ['an ftp URL', 'ftp://localhost'],
    ['no scheme', 'localhost:4200'],
  ])('rejects a value with %s', (_label, value) => {
    expect(issuesOf({ FRONTEND_URL: value }).map((i) => i.path)).toEqual([
      'FRONTEND_URL',
    ]);
  });

  it("defaults to APP_URL's origin", () => {
    const env = envSchema.parse({ APP_URL: 'https://app.example.com/' });
    expect(frontendOrigin(env)).toBe('https://app.example.com');
    expect(
      frontendOrigin(
        envSchema.parse({
          APP_URL: 'http://localhost:3000',
          FRONTEND_URL: 'http://localhost:4200',
        }),
      ),
    ).toBe('http://localhost:4200');
  });
});

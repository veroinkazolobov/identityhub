import { JiraApiClient, JiraApiError } from './jira-api.client';
import { pickIssueType, projectKeySchema } from './jira-projects.service';

const respond = (status: number, body: unknown) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
  });

const BASE = 'https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/';

describe('JiraApiClient', () => {
  const client = new JiraApiClient();
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  const lastRequest = () => {
    const [url, init] = fetchMock.mock.calls.at(-1) as [URL, RequestInit];
    return { url: url.toString(), init };
  };
  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error('expected a failure');
      },
      (e: unknown) => e as JiraApiError,
    );

  it('searches creatable projects on the site, with the bearer token', async () => {
    fetchMock.mockResolvedValue(
      respond(200, {
        values: [
          { id: '10000', key: 'SEC', name: 'Security', style: 'classic' },
        ],
        isLast: false,
        total: 120,
      }),
    );
    await expect(
      client.searchProjects('at', 'cloud-1', 'sec ops'),
    ).resolves.toEqual({
      projects: [{ id: '10000', key: 'SEC', name: 'Security' }],
      hasMore: true,
    });
    const { url, init } = lastRequest();
    expect(url).toBe(
      `${BASE}project/search?action=create&orderBy=name&maxResults=50&query=sec+ops`,
    );
    expect(init.method).toBeUndefined(); // GET
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers).toMatchObject({ Authorization: 'Bearer at' });
  });

  it('omits an empty query; isLast true means no more', async () => {
    fetchMock.mockResolvedValue(respond(200, { values: [], isLast: true }));
    await expect(client.searchProjects('at', 'cloud-1', '')).resolves.toEqual({
      projects: [],
      hasMore: false,
    });
    expect(lastRequest().url).toBe(
      `${BASE}project/search?action=create&orderBy=name&maxResults=50`,
    );
  });

  it('gets a project by key, URL-encoded', async () => {
    fetchMock.mockResolvedValue(
      respond(200, { id: '1', key: 'ÄB_1', name: 'x', issueTypes: [] }),
    );
    await client.getProject('at', 'cloud-1', 'ÄB_1');
    expect(lastRequest().url).toBe(`${BASE}project/%C3%84B_1`);
  });

  it.each(['.', '..', ''])(
    'refuses the key %j without a request',
    async (key) => {
      expect(
        (await failure(client.getProject('at', 'cloud-1', key))).kind,
      ).toBe('rejected');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each(['../../oauth/token', 'A/B', 'A?B', 'A#B', '%2E%2E'])(
    'never leaves the site API for the key %j',
    async (key) => {
      fetchMock.mockResolvedValue(
        respond(200, { id: '1', key: 'K', name: 'n' }),
      );
      await failure(client.getProject('at', 'cloud-1', key)).catch(() => {});
      for (const [url] of fetchMock.mock.calls as [URL][]) {
        expect(url.toString().startsWith(`${BASE}project/`)).toBe(true);
        // ['', ex, jira, cloud-1, rest, api, 3, project, <key>]
        expect(new URL(url).pathname.split('/')).toHaveLength(9);
      }
    },
  );

  it('reads creatable issue types (issueTypes or values)', async () => {
    const types = [
      { id: '1', name: 'Task', subtask: false, iconUrl: 'x' },
      { id: '2', name: 'Sub-task', subtask: true },
    ];
    fetchMock.mockResolvedValueOnce(respond(200, { issueTypes: types }));
    fetchMock.mockResolvedValueOnce(respond(200, { values: types }));
    for (let i = 0; i < 2; i += 1) {
      await expect(
        client.creatableIssueTypes('at', 'cloud-1', '10000'),
      ).resolves.toEqual([
        { id: '1', name: 'Task', subtask: false },
        { id: '2', name: 'Sub-task', subtask: true },
      ]);
    }
    expect(lastRequest().url).toBe(
      `${BASE}issue/createmeta/10000/issuetypes?maxResults=200`,
    );
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [400, 'rejected'],
    [409, 'rejected'],
    [429, 'rate_limited'],
    [408, 'unknown_outcome'],
    [500, 'unknown_outcome'],
    [502, 'unknown_outcome'],
    [503, 'unknown_outcome'],
  ])('HTTP %i is %s', async (status, kind) => {
    fetchMock.mockResolvedValue(
      respond(status, { errorMessages: ['secret detail'] }),
    );
    const error = await failure(client.getProject('at', 'cloud-1', 'SEC'));
    expect(error).toBeInstanceOf(JiraApiError);
    expect(error.kind).toBe(kind);
    expect(error.status).toBe(status);
    expect(error.message).not.toContain('secret');
  });

  it.each([
    ['a timeout', new DOMException('timed out', 'TimeoutError')],
    ['a network error', new TypeError('fetch failed')],
  ])('%s is an unknown outcome', async (_label, thrown) => {
    fetchMock.mockRejectedValue(thrown);
    expect((await failure(client.searchProjects('at', 'c', ''))).kind).toBe(
      'unknown_outcome',
    );
  });

  it.each([
    ['search without values', () => client.searchProjects('at', 'c', ''), {}],
    [
      'a project without key',
      () => client.getProject('at', 'c', 'K'),
      { id: '1' },
    ],
    [
      'issue types as a list',
      () => client.creatableIssueTypes('at', 'c', '1'),
      [],
    ],
    ['non-JSON', () => client.getProject('at', 'c', 'K'), '<html>'],
  ])('rejects %s as invalid_response', async (_label, call, body) => {
    fetchMock.mockResolvedValue(respond(200, body));
    expect((await failure(call())).kind).toBe('invalid_response');
  });
});

describe('JiraApiClient: creating issues', () => {
  const client = new JiraApiClient();
  let fetchMock: jest.SpyInstance;
  const ISSUE = {
    projectId: '10000',
    issueTypeId: '10001',
    summary: 'Stale key',
    description: {
      type: 'doc' as const,
      version: 1 as const,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'd' }] }],
    },
    labels: ['identityhub', 'severity-high'],
  };

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error('expected a failure');
      },
      (e: unknown) => e as JiraApiError,
    );
  const create = () => client.createIssue('at', 'cloud-1', ISSUE);

  it('POSTs the fields as JSON to the site, with the bearer token', async () => {
    fetchMock.mockResolvedValue(
      respond(201, {
        id: '20001',
        key: 'SEC-1',
        self: 'https://evil.example/rest/api/3/issue/20001',
      }),
    );
    await expect(create()).resolves.toEqual({ id: '20001', key: 'SEC-1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe(`${BASE}issue`);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers).toEqual({
      Accept: 'application/json',
      Authorization: 'Bearer at',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(init.body as string)).toEqual({
      fields: {
        project: { id: '10000' },
        issuetype: { id: '10001' },
        summary: 'Stale key',
        description: ISSUE.description,
        labels: ['identityhub', 'severity-high'],
      },
    });
  });

  it.each([
    ['no key', { id: '20001' }],
    ['no id', { key: 'SEC-1' }],
    ['a malformed key', { id: '20001', key: '../SEC 1' }],
    ['a non-numeric id', { id: 'abc', key: 'SEC-1' }],
    ['an empty body', ''],
    ['non-JSON', '<html>ok</html>'],
  ])(
    'a 2xx with %s is an unknown outcome (the issue may exist)',
    async (_l, body) => {
      fetchMock.mockResolvedValue(respond(201, body));
      expect((await failure(create())).kind).toBe('unknown_outcome');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [400, 'rejected'],
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [429, 'rate_limited'],
    [408, 'unknown_outcome'],
    [500, 'unknown_outcome'],
    [502, 'unknown_outcome'],
    [503, 'unknown_outcome'],
    [504, 'unknown_outcome'],
  ])('HTTP %i is %s, sent once', async (status, kind) => {
    fetchMock.mockResolvedValue(respond(status, { errorMessages: ['secret'] }));
    const error = await failure(create());
    expect(error.kind).toBe(kind);
    expect(error.status).toBe(status);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a timeout', new DOMException('timed out', 'TimeoutError')],
    ['a dropped connection', new TypeError('fetch failed')],
  ])('%s is an unknown outcome, sent once', async (_l, thrown) => {
    fetchMock.mockRejectedValue(thrown);
    expect((await failure(create())).kind).toBe('unknown_outcome');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a 400 keeps the refused field names, never Jira's messages", async () => {
    fetchMock.mockResolvedValue(
      respond(400, {
        errorMessages: ['secret message'],
        errors: {
          issuetype: 'secret: type invalid',
          customfield_10020: 'secret: required',
          'bad name with spaces': 'x',
        },
      }),
    );
    const error = await failure(create());
    expect(error.fields).toEqual(['issuetype', 'customfield_10020']);
    expect(error.message).not.toContain('secret');
  });

  it.each(['fields', 'results', 'values'])(
    'reads the create-screen fields of an issue type (as %s)',
    async (property) => {
      const fields = [
        {
          fieldId: 'summary',
          name: 'Summary',
          required: true,
          hasDefaultValue: false,
          key: 'summary',
          operations: ['set'],
          schema: { type: 'string', system: 'summary' },
        },
        { fieldId: 'customfield_1', name: 'Team', required: true },
      ];
      fetchMock.mockResolvedValueOnce(
        respond(200, {
          [property]: fields,
          maxResults: 200,
          startAt: 0,
          total: 2,
        }),
      );
      await expect(
        client.issueTypeFields('at', 'cloud-1', '10000', '10001'),
      ).resolves.toEqual([
        {
          fieldId: 'summary',
          name: 'Summary',
          required: true,
          hasDefaultValue: false,
          operations: ['set'],
        },
        {
          fieldId: 'customfield_1',
          name: 'Team',
          required: true,
          hasDefaultValue: false,
        },
      ]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
      expect(url.toString()).toBe(
        `${BASE}issue/createmeta/10000/issuetypes/10001?maxResults=200`,
      );
      expect(init.method).toBeUndefined();
    },
  );

  const fieldsNamed = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      fieldId: `f${from + i}`,
      name: `F${from + i}`,
      required: false,
      operations: ['set'],
    }));

  it('reads every page, so a field on a later page is not missed', async () => {
    // Jira may return smaller pages than asked for.
    fetchMock.mockResolvedValueOnce(
      respond(200, {
        fields: fieldsNamed(0, 50),
        maxResults: 50,
        startAt: 0,
        total: 120,
      }),
    );
    fetchMock.mockResolvedValueOnce(
      respond(200, {
        fields: fieldsNamed(50, 50),
        maxResults: 50,
        startAt: 50,
        total: 120,
      }),
    );
    fetchMock.mockResolvedValueOnce(
      respond(200, {
        fields: fieldsNamed(100, 20),
        maxResults: 50,
        startAt: 100,
        total: 120,
      }),
    );
    const fields = await client.issueTypeFields(
      'at',
      'cloud-1',
      '10000',
      '10001',
    );
    expect(fields.map((f) => f.fieldId)).toEqual(
      fieldsNamed(0, 120).map((f) => f.fieldId),
    );
    expect(fetchMock.mock.calls.map(([url]) => (url as URL).search)).toEqual([
      '?maxResults=200',
      '?maxResults=200&startAt=50',
      '?maxResults=200&startAt=100',
    ]);
  });

  it('without a total, stops at a page shorter than the page size', async () => {
    fetchMock.mockResolvedValueOnce(
      respond(200, { fields: fieldsNamed(0, 50), maxResults: 50 }),
    );
    fetchMock.mockResolvedValueOnce(
      respond(200, { fields: fieldsNamed(50, 3), maxResults: 50 }),
    );
    const fields = await client.issueTypeFields(
      'at',
      'cloud-1',
      '10000',
      '10001',
    );
    expect(fields).toHaveLength(53);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('stops at an empty page even if the total says more', async () => {
    fetchMock.mockResolvedValueOnce(
      respond(200, { fields: fieldsNamed(0, 2), total: 5 }),
    );
    fetchMock.mockResolvedValueOnce(respond(200, { fields: [], total: 5 }));
    const fields = await client.issueTypeFields(
      'at',
      'cloud-1',
      '10000',
      '10001',
    );
    expect(fields).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a list that never ends is an invalid response', async () => {
    let next = 0;
    fetchMock.mockImplementation(() => {
      const page = fieldsNamed(next, 200);
      next += 200;
      return Promise.resolve(respond(200, { fields: page, total: 100_000 }));
    });
    const error = await failure(
      client.issueTypeFields('at', 'cloud-1', '10000', '10001'),
    );
    expect(error.kind).toBe('invalid_response');
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it.each([
    ['no field list', { total: 0 }],
    ['a field without an id', { fields: [{ name: 'X', required: true }] }],
    [
      'non-string operations',
      {
        fields: [{ fieldId: 'x', name: 'X', required: false, operations: [1] }],
      },
    ],
    ['a negative total', { fields: [], total: -1 }],
  ])('%s is an invalid response', async (_, body) => {
    fetchMock.mockResolvedValueOnce(respond(200, body));
    const error = await failure(
      client.issueTypeFields('at', 'cloud-1', '10000', '10001'),
    );
    expect(error.kind).toBe('invalid_response');
  });

  it('refuses unusable stored ids without a request', async () => {
    const error = await failure(
      client.issueTypeFields('at', 'cloud-1', '10000', '..'),
    );
    expect(error.kind).toBe('rejected');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('projectKeySchema', () => {
  it.each([
    [' sec ', 'SEC'],
    ['ab_12', 'AB_12'],
    ['ÄÖ', 'ÄÖ'],
    ['A'.repeat(100), 'A'.repeat(100)],
  ])('normalizes %j to %j', (input, expected) => {
    expect(projectKeySchema.parse(input)).toBe(expected);
  });

  it.each(['', '  ', 'A B', 'A-B', '..', 'A/B', 'A%2F', 'A'.repeat(101)])(
    'rejects %j',
    (input) => {
      expect(projectKeySchema.safeParse(input).success).toBe(false);
    },
  );
});

describe('pickIssueType', () => {
  const t = (id: string, name: string, subtask = false) => ({
    id,
    name,
    subtask,
  });

  it('prefers Task, case-insensitively', () => {
    expect(pickIssueType([t('1', 'Bug'), t('2', 'task')])?.id).toBe('2');
  });

  it('else takes the first non-subtask type', () => {
    expect(pickIssueType([t('1', 'Sub', true), t('2', 'Bug')])?.id).toBe('2');
  });

  it('is null when only sub-tasks (or nothing) can be created', () => {
    expect(pickIssueType([t('1', 'Sub-task', true)])).toBeNull();
    expect(pickIssueType([])).toBeNull();
  });
});

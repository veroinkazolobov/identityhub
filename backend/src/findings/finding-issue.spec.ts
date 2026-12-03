import { findingIssue } from './finding-issue';
import { findingInputSchema } from './finding.schema';

const text = (t: string) => ({ type: 'text', text: t });
const footer = {
  type: 'paragraph',
  content: [
    { type: 'text', text: 'Reported via IdentityHub', marks: [{ type: 'em' }] },
  ],
};

describe('findingIssue', () => {
  it('title as summary; severity first in the description and as a label', () => {
    const issue = findingIssue({
      title: 'Stale key',
      description: 'Unused for 180 days.',
      severity: 'high',
    });
    expect(issue.summary).toBe('Stale key');
    expect(issue.labels).toEqual(['identityhub', 'severity-high']);
    expect(issue.description).toEqual({
      type: 'doc',
      version: 1,
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Severity: ', marks: [{ type: 'strong' }] },
            text('High'),
          ],
        },
        { type: 'paragraph', content: [text('Unused for 180 days.')] },
        footer,
      ],
    });
  });

  it.each([
    ['low', 'Low'],
    ['medium', 'Medium'],
    ['high', 'High'],
    ['critical', 'Critical'],
  ] as const)('severity %s: label severity-%s and "%s"', (severity, name) => {
    const issue = findingIssue({ title: 't', description: 'd', severity });
    expect(issue.labels).toEqual(['identityhub', `severity-${severity}`]);
    expect(issue.description.content[0].content?.[1]).toEqual(text(name));
  });

  it('without severity: only the identityhub label, no severity line', () => {
    const issue = findingIssue({ title: 't', description: 'd' });
    expect(issue.labels).toEqual(['identityhub']);
    expect(issue.description.content).toEqual([
      { type: 'paragraph', content: [text('d')] },
      footer,
    ]);
  });

  it('blank lines start paragraphs, single line breaks are hard breaks', () => {
    const { description } = findingIssue({
      title: 't',
      description: 'one\r\ntwo  \n\n \t \nthree\n\n\n\nfour',
    });
    expect(description.content.slice(0, -1)).toEqual([
      {
        type: 'paragraph',
        content: [text('one'), { type: 'hardBreak' }, text('two')],
      },
      { type: 'paragraph', content: [text('three')] },
      { type: 'paragraph', content: [text('four')] },
    ]);
  });

  it('never sends an empty text node', () => {
    const { description } = findingIssue({
      title: 't',
      description: 'a\n\n\n  \n\nb\n',
    });
    const texts = JSON.stringify(description).match(/"text":"[^"]*"/g) ?? [];
    expect(texts).not.toContain('"text":""');
  });

  it('keeps markup and HTML as plain text', () => {
    const raw = '*bold* {code} [link|https://x] <script>alert(1)</script> 🔑';
    const { description } = findingIssue({ title: 't', description: raw });
    expect(description.content[0]).toEqual({
      type: 'paragraph',
      content: [text(raw)],
    });
  });
});

describe('findingInputSchema', () => {
  const valid = { title: 'Stale key', description: 'Unused.' };

  it('trims, accepts a missing or null severity', () => {
    expect(
      findingInputSchema.parse({ title: '  t  ', description: ' d\n ' }),
    ).toEqual({ title: 't', description: 'd', severity: undefined });
    expect(
      findingInputSchema.parse({ ...valid, severity: null }).severity,
    ).toBeUndefined();
    expect(
      findingInputSchema.parse({ ...valid, severity: 'critical' }).severity,
    ).toBe('critical');
  });

  it('accepts the limits exactly, and line breaks and tabs in the description', () => {
    expect(
      findingInputSchema.safeParse({
        title: 'x'.repeat(255),
        description: `${'y'.repeat(9_990)}\n\tz\r\n`,
      }).success,
    ).toBe(true);
  });

  it.each([
    ['a missing title', { description: 'd' }],
    ['a blank title', { ...valid, title: '   ' }],
    ['a 256-character title', { ...valid, title: 'x'.repeat(256) }],
    ['a title with a line break', { ...valid, title: 'a\nb' }],
    ['a title with a tab', { ...valid, title: 'a\tb' }],
    ['a missing description', { title: 't' }],
    ['a blank description', { ...valid, description: ' \n ' }],
    [
      'a 10,001-character description',
      { ...valid, description: 'y'.repeat(10_001) },
    ],
    ['a NUL in the description', { ...valid, description: 'a\u0000b' }],
    ['an unknown severity', { ...valid, severity: 'urgent' }],
    ['an upper-case severity', { ...valid, severity: 'HIGH' }],
    ['a non-string title', { ...valid, title: 42 }],
    ['an organizationId', { ...valid, organizationId: 'other-org' }],
    ['any other extra field', { ...valid, projectKey: 'OTHER' }],
  ])('refuses %s', (_label, input) => {
    expect(findingInputSchema.safeParse(input).success).toBe(false);
  });
});

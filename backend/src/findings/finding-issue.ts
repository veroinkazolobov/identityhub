import type { AdfDocument, AdfNode } from '../jira/jira-api.client';
import type { IssueContent } from '../jira/jira-issues.service';
import type { FindingInput, Severity } from './finding.schema';

export const IDENTITYHUB_LABEL = 'identityhub';
export const FOOTER = 'Reported via IdentityHub';

const SEVERITY_NAMES: Record<Severity, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  critical: 'Critical',
};

/** The Jira issue for a finding: summary, ADF description and labels. */
export function findingIssue(input: FindingInput): IssueContent {
  return {
    summary: input.title,
    description: describe(input),
    labels: input.severity
      ? [IDENTITYHUB_LABEL, `severity-${input.severity}`]
      : [IDENTITYHUB_LABEL],
  };
}

/**
 * Plain text to Atlassian Document Format: a blank line starts a paragraph,
 * a single line break becomes a hard break. Everything is a text node, so
 * Jira markup or HTML in the input is shown as typed, never interpreted.
 */
function describe(input: FindingInput): AdfDocument {
  const content: AdfNode[] = [];
  if (input.severity) {
    content.push(
      paragraph([
        { type: 'text', text: 'Severity: ', marks: [{ type: 'strong' }] },
        { type: 'text', text: SEVERITY_NAMES[input.severity] },
      ]),
    );
  }
  content.push(...paragraphs(input.description));
  content.push(
    paragraph([{ type: 'text', text: FOOTER, marks: [{ type: 'em' }] }]),
  );
  return { type: 'doc', version: 1, content };
}

function paragraphs(text: string): AdfNode[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)
    .map((block) => {
      const lines = block.split('\n').map((line) => line.trimEnd());
      while (lines.length > 0 && lines[0] === '') lines.shift();
      while (lines.length > 0 && lines.at(-1) === '') lines.pop();
      return lines;
    })
    .filter((lines) => lines.length > 0)
    .map((lines) =>
      paragraph(
        lines.flatMap((line, i): AdfNode[] => [
          ...(i > 0 ? [{ type: 'hardBreak' }] : []),
          // Jira refuses empty text nodes.
          ...(line ? [{ type: 'text', text: line }] : []),
        ]),
      ),
    );
}

const paragraph = (content: AdfNode[]): AdfNode => ({
  type: 'paragraph',
  content,
});

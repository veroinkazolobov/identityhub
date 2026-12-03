import { z } from 'zod';

export const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];

// No control characters at all in the title: Jira's summary is one line.
const SINGLE_LINE = /^\P{Cc}*$/u;
// Line breaks and tabs are fine in the description; other control
// characters are not.
const TEXT = /^(?:\P{Cc}|[\t\n\r])*$/u;

/**
 * A new finding, as the UI (and later the API) sends it. Strict: unknown
 * fields, such as an organization, are refused.
 */
export const findingInputSchema = z.strictObject({
  title: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(SINGLE_LINE, 'must be a single line without control characters'),
  description: z
    .string()
    .trim()
    .min(1)
    .max(10_000)
    .regex(TEXT, 'must not contain control characters'),
  severity: z
    .enum(SEVERITIES)
    .nullish()
    .transform((s) => s ?? undefined),
});

/** A validated finding: trimmed, severity omitted when not given. */
export type FindingInput = Omit<
  z.output<typeof findingInputSchema>,
  'severity'
> & { severity?: Severity };

import { z } from 'zod';

export const createApiKeySchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^\P{Cc}*$/u, 'must be a single line without control characters'),
});

/** The public id part of a key: 16 lowercase hex characters. */
export const apiKeyIdSchema = z.string().regex(/^[0-9a-f]{16}$/);

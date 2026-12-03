/** An API key as listed: never the key itself or its hash. */
export interface ApiKey {
  id: string;
  name: string;
  /** Recognizes the key: its prefix and public id. */
  preview: string;
  createdAt: string;
  createdBy: { displayName: string };
  revokedAt: string | null;
}

/** POST /api/api-keys: the whole key, shown once. */
export interface CreatedApiKey {
  apiKey: ApiKey;
  key: string;
}

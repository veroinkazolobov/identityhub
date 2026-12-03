import { applyDecorators, SetMetadata } from '@nestjs/common';
import { Authenticate } from '@nestjs/authentication';
import { API_KEY_ROUTE, ApiKeyAuth } from './api-key.auth';

/**
 * The only way a route accepts API keys: the key provider ignores keys on
 * any route without this marker, so every other route stays session-only.
 * The route also refuses session cookies.
 */
export const ApiKeyOnly = () =>
  applyDecorators(
    SetMetadata(API_KEY_ROUTE, true),
    Authenticate({ providers: [ApiKeyAuth] }),
  );

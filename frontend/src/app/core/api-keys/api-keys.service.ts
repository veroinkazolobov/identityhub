import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { ApiKey, CreatedApiKey } from './api-keys.models';

/** The organization's API keys (session only, same-origin /api). */
@Injectable({ providedIn: 'root' })
export class ApiKeysService {
  private readonly http = inject(HttpClient);

  async list(): Promise<ApiKey[]> {
    const result = await firstValueFrom(this.http.get<{ apiKeys: ApiKey[] }>('/api/api-keys'));
    return result.apiKeys;
  }

  create(name: string): Promise<CreatedApiKey> {
    return firstValueFrom(this.http.post<CreatedApiKey>('/api/api-keys', { name }));
  }

  async revoke(id: string): Promise<void> {
    await firstValueFrom(this.http.delete<void>(`/api/api-keys/${encodeURIComponent(id)}`));
  }
}

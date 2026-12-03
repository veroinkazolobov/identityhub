import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ApiKeysService } from './api-keys.service';

describe('ApiKeysService', () => {
  let service: ApiKeysService;
  let http: HttpTestingController;
  const key = {
    id: '0123456789abcdef',
    name: 'CI',
    preview: 'ihub_0123456789abcdef_…',
    createdAt: '2026-12-03T10:00:00.000Z',
    createdBy: { displayName: 'Alice' },
    revokedAt: null,
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(ApiKeysService);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  it('lists keys', async () => {
    const result = service.list();
    http.expectOne({ method: 'GET', url: '/api/api-keys' }).flush({ apiKeys: [key] });
    await expect(result).resolves.toEqual([key]);
  });

  it('creates a key with its name only', async () => {
    const result = service.create('CI');
    const req = http.expectOne({ method: 'POST', url: '/api/api-keys' });
    expect(req.request.body).toEqual({ name: 'CI' });
    req.flush({ apiKey: key, key: 'ihub_0123456789abcdef_secret' });
    await expect(result).resolves.toEqual({ apiKey: key, key: 'ihub_0123456789abcdef_secret' });
  });

  it('revokes by id', async () => {
    const result = service.revoke('0123456789abcdef');
    http
      .expectOne({ method: 'DELETE', url: '/api/api-keys/0123456789abcdef' })
      .flush(null, { status: 204, statusText: 'No Content' });
    await result;
  });
});

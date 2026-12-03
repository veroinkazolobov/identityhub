import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { AuthSession } from './auth.models';
import { AuthService } from './auth.service';

const SESSION: AuthSession = {
  user: { id: 'u1', email: 'alice@acme.test', displayName: 'Alice Anders' },
  organization: { id: 'o1', name: 'Acme Corp', slug: 'acme' },
};

describe('AuthService', () => {
  let service: AuthService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(AuthService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('loads the session from /api/auth/me once', async () => {
    const first = service.ensureLoaded();
    const second = service.ensureLoaded();
    http.expectOne('/api/auth/me').flush(SESSION);
    await expect(first).resolves.toEqual(SESSION);
    await expect(second).resolves.toEqual(SESSION);
    expect(service.isAuthenticated()).toBe(true);
    await service.ensureLoaded();
    http.expectNone('/api/auth/me');
  });

  it('treats a 401 from /me as signed out and asks again next time', async () => {
    const result = service.ensureLoaded();
    http.expectOne('/api/auth/me').flush(null, { status: 401, statusText: 'Unauthorized' });
    await expect(result).resolves.toBeNull();
    expect(service.isAuthenticated()).toBe(false);
    const retry = service.ensureLoaded();
    http.expectOne('/api/auth/me').flush(SESSION);
    await expect(retry).resolves.toEqual(SESSION);
  });

  it('posts the credentials on login and stores the session', async () => {
    const result = service.login('alice@acme.test', 'secret');
    const req = http.expectOne('/api/auth/login');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ email: 'alice@acme.test', password: 'secret' });
    req.flush(SESSION);
    await expect(result).resolves.toEqual(SESSION);
    expect(service.session()).toEqual(SESSION);
    await expect(service.ensureLoaded()).resolves.toEqual(SESSION);
  });

  it('rejects a failed login with the HTTP error and stays signed out', async () => {
    const result = service.login('alice@acme.test', 'wrong');
    http
      .expectOne('/api/auth/login')
      .flush({ message: 'Invalid email or password' }, { status: 401, statusText: 'Unauthorized' });
    await expect(result).rejects.toMatchObject({ status: 401 });
    expect(service.isAuthenticated()).toBe(false);
  });

  it('logs out on the server and clears the local session', async () => {
    const login = service.login('alice@acme.test', 'secret');
    http.expectOne('/api/auth/login').flush(SESSION);
    await login;
    const logout = service.logout();
    const req = http.expectOne('/api/auth/logout');
    expect(req.request.method).toBe('POST');
    req.flush(null, { status: 204, statusText: 'No Content' });
    await logout;
    expect(service.session()).toBeNull();
  });

  it('clears the local session even if the logout request fails', async () => {
    const logout = service.logout();
    http.expectOne('/api/auth/logout').error(new ProgressEvent('error'));
    await expect(logout).rejects.toBeDefined();
    expect(service.isAuthenticated()).toBe(false);
  });
});

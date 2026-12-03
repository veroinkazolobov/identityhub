import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { unauthorizedInterceptor } from './unauthorized.interceptor';

describe('unauthorizedInterceptor', () => {
  const clear = vi.fn();
  let http: HttpClient;
  let backend: HttpTestingController;
  let navigate: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    clear.mockReset();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([unauthorizedInterceptor])),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { clear } },
      ],
    });
    http = TestBed.inject(HttpClient);
    backend = TestBed.inject(HttpTestingController);
    navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  });

  afterEach(() => backend.verify());

  async function call(url: string, status: number) {
    const result = firstValueFrom(http.get(url)).catch((e: unknown) => e);
    backend.expectOne(url).flush(null, { status, statusText: 'x' });
    return result;
  }

  it('on a 401 from the API: clears the session, goes to /login, and rethrows', async () => {
    const error = await call('/api/findings', 401);
    expect(error).toMatchObject({ status: 401 });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(['/login'], { queryParams: { returnUrl: '/' } });
  });

  it.each(['/api/auth/login', '/api/auth/me', '/api/auth/logout'])(
    'leaves the 401 of %s to its caller',
    async (url) => {
      await call(url, 401);
      expect(clear).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it.each([403, 429, 500])('ignores status %s', async (status) => {
    await call('/api/findings', status);
    expect(clear).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('ignores 401s from other origins', async () => {
    await call('https://other.example/api/x', 401);
    expect(clear).not.toHaveBeenCalled();
  });
});

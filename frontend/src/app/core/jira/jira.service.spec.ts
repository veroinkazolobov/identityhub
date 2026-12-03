import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { JiraService, UnexpectedAuthorizeUrlError } from './jira.service';

describe('JiraService', () => {
  let service: JiraService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(JiraService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('loads the connection', async () => {
    const result = service.getConnection();
    http.expectOne({ method: 'GET', url: '/api/jira/connection' }).flush({
      status: 'NOT_CONNECTED',
    });
    await expect(result).resolves.toEqual({ status: 'NOT_CONNECTED' });
  });

  it('starts connecting and returns the Atlassian consent URL', async () => {
    const url = 'https://auth.atlassian.com/authorize?client_id=x&state=y';
    const result = service.startConnect();
    const req = http.expectOne({ method: 'POST', url: '/api/jira/oauth/start' });
    expect(req.request.body).toBeNull();
    req.flush({ authorizeUrl: url });
    await expect(result).resolves.toBe(url);
  });

  it.each([
    'https://evil.example/authorize',
    'https://auth.atlassian.com.evil.example/authorize',
    'https://auth.atlassian.com@evil.example/authorize',
    'http://auth.atlassian.com/authorize',
    'javascript:alert(1)',
    '//auth.atlassian.com/authorize',
  ])('refuses a consent URL outside Atlassian: %s', async (authorizeUrl) => {
    const result = service.startConnect();
    http.expectOne('/api/jira/oauth/start').flush({ authorizeUrl });
    await expect(result).rejects.toBeInstanceOf(UnexpectedAuthorizeUrlError);
  });

  it('refuses a response without a URL', async () => {
    const result = service.startConnect();
    http.expectOne('/api/jira/oauth/start').flush({});
    await expect(result).rejects.toBeInstanceOf(UnexpectedAuthorizeUrlError);
  });

  it('selects a site by cloud id only', async () => {
    const result = service.selectSite('cloud-b');
    const req = http.expectOne({ method: 'PUT', url: '/api/jira/connection/site' });
    expect(req.request.body).toEqual({ cloudId: 'cloud-b' });
    req.flush({ status: 'ACTIVE' });
    await expect(result).resolves.toEqual({ status: 'ACTIVE' });
  });

  it('searches projects with a trimmed query', async () => {
    const page = { projects: [{ id: '1', key: 'SEC', name: 'Security' }], hasMore: false };
    const result = service.searchProjects('  sec ops ');
    const req = http.expectOne((r) => r.method === 'GET' && r.url === '/api/jira/projects');
    expect(req.request.params.get('query')).toBe('sec ops');
    req.flush(page);
    await expect(result).resolves.toEqual(page);
  });

  it('searches without a query parameter when the text is blank', async () => {
    const result = service.searchProjects('   ');
    const req = http.expectOne((r) => r.url === '/api/jira/projects');
    expect(req.request.params.keys()).toEqual([]);
    req.flush({ projects: [], hasMore: false });
    await result;
  });

  it('selects a project by key only', async () => {
    const result = service.selectProject('SEC');
    const req = http.expectOne({ method: 'PUT', url: '/api/jira/connection/project' });
    expect(req.request.body).toEqual({ projectKey: 'SEC' });
    req.flush({ status: 'ACTIVE' });
    await expect(result).resolves.toEqual({ status: 'ACTIVE' });
  });

  it('disconnects', async () => {
    const result = service.disconnect();
    http.expectOne({ method: 'DELETE', url: '/api/jira/connection' }).flush(null, {
      status: 204,
      statusText: 'No Content',
    });
    await expect(result).resolves.toBeNull();
  });
});

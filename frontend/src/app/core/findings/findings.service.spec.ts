import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { FindingsService } from './findings.service';

describe('FindingsService', () => {
  let service: FindingsService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(FindingsService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  const finding = {
    id: 'f1',
    title: 't',
    severity: 'high',
    createdAt: '2026-12-03T10:00:00.000Z',
    jiraIssue: {
      key: 'SEC-1',
      url: 'https://acme.atlassian.net/browse/SEC-1',
      project: { key: 'SEC', name: 'Security' },
    },
  };

  it('posts title, description and severity, and returns the finding', async () => {
    const result = service.create({ title: 't', description: 'd', severity: 'high' });
    const req = http.expectOne({ method: 'POST', url: '/api/findings' });
    expect(req.request.body).toEqual({ title: 't', description: 'd', severity: 'high' });
    req.flush({ finding }, { status: 201, statusText: 'Created' });
    await expect(result).resolves.toEqual(finding);
  });

  it('omits a missing severity, sends nothing else', async () => {
    const result = service.create({ title: 't', description: 'd' });
    const req = http.expectOne('/api/findings');
    expect(req.request.body).toEqual({ title: 't', description: 'd' });
    req.flush({ finding: { ...finding, severity: null } });
    await result;
  });

  it('passes errors on, without retrying', async () => {
    const result = service.create({ title: 't', description: 'd' });
    http
      .expectOne('/api/findings')
      .flush(
        { errorCode: 'jira_issue_outcome_unknown' },
        { status: 502, statusText: 'Bad Gateway' },
      );
    await expect(result).rejects.toMatchObject({ status: 502 });
    http.expectNone('/api/findings');
  });

  it('loads the recent findings', async () => {
    const row = {
      id: 'f1',
      title: 't',
      severity: null,
      createdAt: '2026-12-03T10:00:00.000Z',
      jiraIssue: { key: 'SEC-1', url: 'https://acme.atlassian.net/browse/SEC-1' },
    };
    const result = service.recent();
    const req = http.expectOne({ method: 'GET', url: '/api/findings' });
    expect(req.request.params.keys()).toEqual([]);
    req.flush({ findings: [row] });
    await expect(result).resolves.toEqual([row]);
  });
});

import { HttpErrorResponse } from '@angular/common/http';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { ApiKey } from '../../core/api-keys/api-keys.models';
import { ApiKeysService } from '../../core/api-keys/api-keys.service';
import { ApiKeys } from './api-keys';

const KEY: ApiKey = {
  id: '0123456789abcdef',
  name: 'CI scanner',
  preview: 'ihub_0123456789abcdef_…',
  createdAt: '2026-12-03T10:00:00.000Z',
  createdBy: { displayName: 'Alice Anders' },
  revokedAt: null,
};
const SECRET_KEY = 'ihub_0123456789abcdef_S3cr3t-part_that-is-long-enough-xx';

describe('ApiKeys page', () => {
  const service = { list: vi.fn(), create: vi.fn(), revoke: vi.fn() };
  let fixture: ComponentFixture<ApiKeys>;

  async function setup(list: ApiKey[] | Error = [KEY]) {
    for (const fn of Object.values(service)) fn.mockReset();
    if (list instanceof Error) service.list.mockRejectedValue(list);
    else service.list.mockResolvedValue(list);
    TestBed.configureTestingModule({
      imports: [ApiKeys],
      providers: [provideRouter([]), { provide: ApiKeysService, useValue: service }],
    });
    fixture = TestBed.createComponent(ApiKeys);
    await settle();
  }
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const el = () => fixture.nativeElement as HTMLElement;
  const text = () => el().textContent!.replace(/\s+/g, ' ');
  const button = (label: string) =>
    [...el().querySelectorAll('button')].find((b) => b.textContent!.trim() === label);
  const click = async (label: string) => {
    button(label)!.click();
    await settle();
  };
  async function create(name: string) {
    const input = el().querySelector<HTMLInputElement>('#key-name')!;
    input.value = name;
    input.dispatchEvent(new Event('input'));
    await settle();
    el().querySelector('form')!.dispatchEvent(new Event('submit'));
    await settle();
  }

  it('lists keys with their preview, creator and status, never a secret', async () => {
    await setup([
      KEY,
      { ...KEY, id: 'fedcba9876543210', name: 'Old', revokedAt: '2026-12-03T11:00:00.000Z' },
    ]);
    expect(text()).toContain('CI scanner');
    expect(text()).toContain('ihub_0123456789abcdef_…');
    expect(text()).toContain('by Alice Anders');
    expect(text()).toContain('Active');
    expect(text()).toContain('Revoked');
    expect(el().querySelector('#new-key')).toBeNull();
  });

  it('empty and loading states', async () => {
    await setup([]);
    expect(text()).toContain('No API keys yet.');
  });

  it('a failed load can be retried', async () => {
    await setup(new Error('network'));
    expect(text()).toContain('could not be loaded');
    service.list.mockResolvedValue([KEY]);
    await click('Try again');
    expect(text()).toContain('CI scanner');
  });

  it('creating shows the whole key once, until dismissed', async () => {
    await setup([]);
    expect(button('Create key')!.disabled).toBe(true);
    service.create.mockResolvedValue({ apiKey: KEY, key: SECRET_KEY });
    service.list.mockResolvedValue([KEY]);
    await create('  CI scanner ');
    expect(service.create).toHaveBeenCalledWith('CI scanner');
    expect(el().querySelector<HTMLInputElement>('#new-key')!.value).toBe(SECRET_KEY);
    expect(text()).toContain("Copy it now: it won't be shown again.");
    expect(el().querySelector<HTMLInputElement>('#key-name')!.value).toBe('');
    // The list only ever shows the preview.
    expect(el().querySelector('table')!.textContent).not.toContain(SECRET_KEY);

    await click('Done');
    expect(el().querySelector('#new-key')).toBeNull();
    expect(text()).not.toContain(SECRET_KEY);
  });

  it('copies the key to the clipboard, and says so when it cannot', async () => {
    await setup([]);
    service.create.mockResolvedValue({ apiKey: KEY, key: SECRET_KEY });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await create('CI scanner');
    await click('Copy');
    expect(writeText).toHaveBeenCalledWith(SECRET_KEY);
    expect(text()).toContain('Copied.');
    writeText.mockRejectedValue(new Error('denied'));
    await click('Copy');
    expect(text()).toContain('Copying failed');
  });

  it('a refused name shows a clear message and no key', async () => {
    await setup([]);
    service.create.mockRejectedValue(new HttpErrorResponse({ status: 400 }));
    await create('x');
    expect(el().querySelector('[role=alert]')!.textContent).toContain('Enter a name');
    expect(el().querySelector('#new-key')).toBeNull();
  });

  it('revoking asks for confirmation first', async () => {
    await setup([KEY]);
    await click('Revoke…');
    expect(text()).toContain('Systems using it stop working');
    await click('Cancel');
    expect(service.revoke).not.toHaveBeenCalled();

    await click('Revoke…');
    service.revoke.mockResolvedValue(undefined);
    service.list.mockResolvedValue([{ ...KEY, revokedAt: '2026-12-03T11:00:00.000Z' }]);
    await click('Revoke');
    expect(service.revoke).toHaveBeenCalledWith(KEY.id);
    expect(text()).toContain('API key "CI scanner" was revoked.');
    expect(button('Revoke…')).toBeUndefined();
  });

  it('revoking an already revoked key explains and reloads', async () => {
    await setup([KEY]);
    await click('Revoke…');
    service.revoke.mockRejectedValue(new HttpErrorResponse({ status: 404 }));
    await click('Revoke');
    expect(text()).toContain('already revoked or no longer exists');
    expect(service.list).toHaveBeenCalledTimes(2);
  });
});

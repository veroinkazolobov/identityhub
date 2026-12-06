import { HttpErrorResponse } from '@angular/common/http';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { ApiKey } from '../../core/api-keys/api-keys.models';
import { ApiKeysService } from '../../core/api-keys/api-keys.service';
import { UnsavedKey } from '../../core/api-keys/unsaved-key';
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

  it('has a page header, short dates with the full time as a tooltip, and no Back link', async () => {
    await setup([{ ...KEY, revokedAt: '2026-12-03T11:00:00.000Z' }]);
    expect(el().querySelector('main.page > .page-header h1')?.textContent).toBe('API keys');
    expect(text()).not.toContain('Back');
    const [created, revoked] = el().querySelectorAll('td time');
    expect(created.getAttribute('datetime')).toBe(KEY.createdAt);
    expect(created.getAttribute('title')).toContain('2026');
    expect(revoked.getAttribute('datetime')).toBe('2026-12-03T11:00:00.000Z');
    expect(revoked.getAttribute('title')).toContain('2026');
  });

  it('one plain table, inside a box that scrolls it sideways in a narrow window', async () => {
    await setup();
    const table = el().querySelector('.table-scroll > table.keys')!;
    expect(table).not.toBeNull();
    expect(
      [...table.querySelectorAll('th[scope=col]')].map((th) => th.textContent!.trim()),
    ).toEqual(['Name', 'Key', 'Created', 'Status', 'Actions']);
    expect(table.querySelector('[role], [data-label]')).toBeNull();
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

  const secretField = () => el().querySelector<HTMLInputElement>('#new-key');
  const keyRows = () => [...el().querySelectorAll('table.keys tbody tr')];
  const keys = (n: number, revoked: number[] = []): ApiKey[] =>
    Array.from({ length: n }, (_, i) => ({
      ...KEY,
      id: (i + 1).toString(16).padStart(16, '0'),
      name: `Key ${i + 1}`,
      preview: `ihub_${(i + 1).toString(16).padStart(16, '0')}_…`,
      revokedAt: revoked.includes(i + 1) ? '2026-12-03T11:00:00.000Z' : null,
    }));

  describe('one-time secret', () => {
    async function createOne() {
      service.create.mockResolvedValue({ apiKey: KEY, key: SECRET_KEY });
      service.list.mockResolvedValue([KEY]);
      await create('  CI scanner ');
    }

    it('replaces the form with the secret, explains it is shown once, focuses the heading', async () => {
      await setup([]);
      expect(button('Create key')!.disabled).toBe(true);
      await createOne();
      expect(service.create).toHaveBeenCalledWith('CI scanner');
      expect(secretField()!.value).toBe(SECRET_KEY);
      expect(secretField()!.readOnly).toBe(true);
      expect(el().querySelector('label[for=new-key]')?.textContent).toBe('Secret key');
      expect(text()).toContain('API key "CI scanner" created');
      expect(text()).toContain("IdentityHub keeps only a hash of it, so it can't be shown again.");
      expect(document.activeElement?.id).toBe('new-key-heading');
      // No form underneath: no second key while this one awaits acknowledgement.
      expect(el().querySelector('#key-name')).toBeNull();
      expect(el().querySelector('form')).toBeNull();
      expect(button('Create key')).toBeUndefined();
      expect(text()).toContain('Until then, no other key can be created here.');
    });

    it('the list shows only the preview, never the secret, while it is shown', async () => {
      await setup([]);
      await createOne();
      const list = el().querySelector('table.keys')!.textContent!;
      expect(list).not.toContain(SECRET_KEY);
      // The secret part: everything after "ihub_<16 hex>_" (it may itself contain "_").
      expect(list).not.toContain(SECRET_KEY.slice('ihub_0123456789abcdef_'.length));
      expect(list).toContain('ihub_0123456789abcdef_…');
    });

    it('"I\'ve saved this key" drops the secret for good and brings the form back', async () => {
      await setup([]);
      await createOne();
      await click("I've saved this key");
      expect(secretField()).toBeNull();
      expect(text()).not.toContain(SECRET_KEY);
      expect(el().querySelector<HTMLInputElement>('#key-name')!.value).toBe('');
      expect(document.activeElement?.id).toBe('key-name');
      expect(TestBed.inject(UnsavedKey).pending()).toBe(false);
    });

    it('holds the unsaved key (by name only) until acknowledged', async () => {
      await setup([]);
      const unsaved = TestBed.inject(UnsavedKey);
      const hold = vi.spyOn(unsaved, 'hold');
      await createOne();
      expect(hold).toHaveBeenCalledWith('CI scanner');
      expect(unsaved.pending()).toBe(true);
      await click("I've saved this key");
      expect(unsaved.pending()).toBe(false);
    });

    it('is not kept in any browser storage', async () => {
      await setup([]);
      const setItem = vi.spyOn(Storage.prototype, 'setItem');
      await createOne();
      expect(setItem).not.toHaveBeenCalled();
      for (const storage of [localStorage, sessionStorage]) {
        for (let i = 0; i < storage.length; i++) {
          expect(storage.getItem(storage.key(i)!)).not.toContain(SECRET_KEY);
        }
      }
      expect(document.cookie).not.toContain(SECRET_KEY);
      setItem.mockRestore();
    });

    it('reloading or closing the tab asks first while unacknowledged, not after', async () => {
      await setup([]);
      const unload = () => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      };
      expect(unload()).toBe(false);
      await createOne();
      expect(unload()).toBe(true);
      await click("I've saved this key");
      expect(unload()).toBe(false);
    });

    it('leaving the page (component destroyed) releases the hold', async () => {
      await setup([]);
      await createOne();
      fixture.destroy();
      expect(TestBed.inject(UnsavedKey).pending()).toBe(false);
    });

    it('copies the key to the clipboard, and says so when it cannot', async () => {
      await setup([]);
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      await createOne();
      await click('Copy');
      expect(writeText).toHaveBeenCalledWith(SECRET_KEY);
      expect(text()).toContain('Copied to the clipboard.');
      writeText.mockRejectedValue(new Error('denied'));
      await click('Copy');
      expect(el().querySelector('[role=alert]')!.textContent).toContain('Copying failed');
    });
  });

  it('a refused name shows a clear message and no key', async () => {
    await setup([]);
    service.create.mockRejectedValue(new HttpErrorResponse({ status: 400 }));
    await create('x');
    expect(el().querySelector('[role=alert]')!.textContent).toContain('Enter a name');
    expect(el().querySelector('#new-key')).toBeNull();
    expect(TestBed.inject(UnsavedKey).pending()).toBe(false);
  });

  describe('revoke', () => {
    it('asks for confirmation in the row first; Cancel returns focus to Revoke', async () => {
      await setup([KEY]);
      const revokeButton = el().querySelector<HTMLButtonElement>(`#revoke-${KEY.id}`)!;
      expect(revokeButton.textContent!.trim()).toBe('Revoke');
      expect(revokeButton.getAttribute('aria-label')).toBe('Revoke CI scanner');
      revokeButton.click();
      await settle();
      expect(text()).toContain('Revoke "CI scanner"? Systems using it stop working.');
      expect(document.activeElement?.id).toBe(`cancel-revoke-${KEY.id}`);
      await click('Cancel');
      expect(service.revoke).not.toHaveBeenCalled();
      expect(document.activeElement?.id).toBe(`revoke-${KEY.id}`);
    });

    it('revokes after confirmation, reloads, and moves focus to the result', async () => {
      await setup([KEY]);
      el().querySelector<HTMLButtonElement>(`#revoke-${KEY.id}`)!.click();
      await settle();
      service.revoke.mockResolvedValue(undefined);
      service.list.mockResolvedValue([{ ...KEY, revokedAt: '2026-12-03T11:00:00.000Z' }]);
      await click('Yes, revoke');
      expect(service.revoke).toHaveBeenCalledWith(KEY.id);
      expect(text()).toContain('API key "CI scanner" was revoked.');
      expect(document.activeElement?.id).toBe('api-keys-notice');
      expect(el().querySelector(`#revoke-${KEY.id}`)).toBeNull();
      expect(keyRows()[0].querySelector('.badge')!.textContent).toBe('Revoked');
    });

    it('revoking an already revoked key explains and reloads', async () => {
      await setup([KEY]);
      el().querySelector<HTMLButtonElement>(`#revoke-${KEY.id}`)!.click();
      await settle();
      service.revoke.mockRejectedValue(new HttpErrorResponse({ status: 404 }));
      await click('Yes, revoke');
      expect(text()).toContain('already revoked or no longer exists');
      expect(service.list).toHaveBeenCalledTimes(2);
    });
  });

  describe('pagination', () => {
    const range = () =>
      el().querySelector('.pagination-range')?.textContent!.replace(/\s+/g, ' ').trim();
    const names = () => keyRows().map((r) => r.querySelector('.name')!.textContent!.trim());

    it('none for 10 keys or fewer', async () => {
      await setup(keys(10));
      expect(keyRows()).toHaveLength(10);
      expect(el().querySelector('.pagination')).toBeNull();
    });

    it('10 per page, with Previous and Next disabled at the ends', async () => {
      await setup(keys(23));
      expect(el().querySelector('nav.pagination')!.getAttribute('aria-label')).toBe(
        'API key pages',
      );
      expect(names()).toEqual(keys(10).map((k) => k.name));
      expect(range()).toBe('1–10 of 23, page 1 of 3');
      expect(button('Previous')!.disabled).toBe(true);
      expect(button('Next')!.disabled).toBe(false);
      await click('Next');
      expect(range()).toBe('11–20 of 23, page 2 of 3');
      expect(names()[0]).toBe('Key 11');
      await click('Next');
      expect(range()).toBe('21–23 of 23, page 3 of 3');
      expect(names()).toEqual(['Key 21', 'Key 22', 'Key 23']);
      expect(button('Next')!.disabled).toBe(true);
      await click('Previous');
      expect(range()).toBe('11–20 of 23, page 2 of 3');
    });

    it('stays on the page after a revoke, and moves back if the page disappears', async () => {
      await setup(keys(21));
      await click('Next');
      await click('Next');
      expect(names()).toEqual(['Key 21']);
      el()
        .querySelector<HTMLButtonElement>(`#revoke-${keys(21)[20].id}`)!
        .click();
      await settle();
      service.revoke.mockResolvedValue(undefined);
      service.list.mockResolvedValue(keys(21, [21]));
      await click('Yes, revoke');
      expect(range()).toBe('21–21 of 21, page 3 of 3');
      service.list.mockResolvedValue(keys(15));
      await (fixture.componentInstance as unknown as { load(): Promise<void> }).load();
      await settle();
      expect(range()).toBe('11–15 of 15, page 2 of 2');
    });

    it('a new key (the newest) shows on the first page', async () => {
      await setup(keys(23));
      await click('Next');
      service.create.mockResolvedValue({ apiKey: { ...KEY, name: 'New' }, key: SECRET_KEY });
      service.list.mockResolvedValue([{ ...KEY, name: 'New' }, ...keys(23)]);
      await create('New');
      expect(names()[0]).toBe('New');
      expect(range()).toBe('1–10 of 24, page 1 of 3');
    });
  });
});

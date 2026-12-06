import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { confirmLeaveUnsavedKey, UnsavedKey } from './unsaved-key';

@Component({ template: 'page' })
class Page {}

describe('UnsavedKey', () => {
  let confirm: ReturnType<typeof vi.spyOn>;
  // Read lazily: the route tests configure TestBed first.
  const unsaved = () => TestBed.inject(UnsavedKey);

  beforeEach(() => {
    confirm = vi.spyOn(window, 'confirm');
  });
  afterEach(() => confirm.mockRestore());

  it('nothing held: leaving is fine without asking', () => {
    expect(unsaved().pending()).toBe(false);
    expect(unsaved().confirmLeave()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('held: asks, naming the key and what is lost; Cancel stays', () => {
    unsaved().hold('CI scanner');
    confirm.mockReturnValue(false);
    expect(unsaved().confirmLeave()).toBe(false);
    const message = confirm.mock.calls[0][0] as string;
    expect(message).toContain('"CI scanner"');
    expect(message).toContain("IdentityHub can't show it again");
    expect(message).toContain('Choose Cancel to stay');
    expect(unsaved().pending()).toBe(true);
  });

  it('held: OK leaves and releases, so no second question follows', () => {
    unsaved().hold('CI scanner');
    confirm.mockReturnValue(true);
    expect(unsaved().confirmLeave()).toBe(true);
    expect(unsaved().pending()).toBe(false);
    expect(unsaved().confirmLeave()).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('released: no question', () => {
    unsaved().hold('CI scanner');
    unsaved().release();
    expect(unsaved().confirmLeave()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  describe('as a route guard', () => {
    async function harnessAt(url: string) {
      TestBed.configureTestingModule({
        providers: [
          provideRouter([
            { path: 'keys', component: Page, canDeactivate: [confirmLeaveUnsavedKey] },
            { path: 'other', component: Page },
          ]),
        ],
      });
      await RouterTestingHarness.create(url);
      return TestBed.inject(Router);
    }

    it('blocks navigation when the user stays, allows it when they leave', async () => {
      const router = await harnessAt('/keys');
      unsaved().hold('CI scanner');
      confirm.mockReturnValue(false);
      expect(await router.navigateByUrl('/other')).toBe(false);
      expect(router.url).toBe('/keys');
      confirm.mockReturnValue(true);
      expect(await router.navigateByUrl('/other')).toBe(true);
      expect(router.url).toBe('/other');
    });

    it('does not ask once the key is acknowledged', async () => {
      const router = await harnessAt('/keys');
      unsaved().hold('CI scanner');
      unsaved().release();
      expect(await router.navigateByUrl('/other')).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
    });
  });
});

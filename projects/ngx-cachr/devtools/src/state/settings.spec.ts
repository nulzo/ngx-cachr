import { computed, DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DevtoolsSettings, type Settings } from './settings';

const STORAGE_KEY = 'ngx-cachr-devtools';
const DEFAULTS: Settings = { isOpen: false, side: 'bottom', size: 420, theme: 'system' };

describe('DevtoolsSettings', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  /** Loads the settings like a page load does: from what is stored. */
  const load = (stored?: string): DevtoolsSettings => {
    TestBed.resetTestingModule();
    if (stored !== undefined) localStorage.setItem(STORAGE_KEY, stored);
    return TestBed.inject(DevtoolsSettings);
  };
  const stored = (): unknown => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');

  it('start closed, at the bottom, following the system theme', () => {
    expect(load().current()).toEqual(DEFAULTS);
  });

  it('store nothing until something changes', () => {
    load();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('remember every setting across a reload', () => {
    const changed: Settings = { isOpen: true, side: 'right', size: 512, theme: 'dark' };
    load().update(changed);
    expect(load().current()).toEqual(changed);
  });

  it('store all settings, not just the one that changed', () => {
    load().update({ theme: 'light' });
    expect(stored()).toEqual({ ...DEFAULTS, theme: 'light' });
  });

  it('apply changes on top of each other', () => {
    const settings = load();
    settings.update({ side: 'right' });
    settings.update({ size: 300 });
    settings.update({ side: 'bottom', isOpen: true });
    expect(settings.current()).toEqual({ ...DEFAULTS, size: 300, isOpen: true });
    expect(stored()).toEqual(settings.current());
  });

  it('use the defaults for what was not stored', () => {
    expect(load('{"side":"right"}').current()).toEqual({ ...DEFAULTS, side: 'right' });
    expect(load('{}').current()).toEqual(DEFAULTS);
  });

  it('do not change the object that consumers already have', () => {
    const settings = load();
    const before = settings.current();
    settings.update({ isOpen: true });
    expect(before).toEqual(DEFAULTS);
    expect(settings.current()).not.toBe(before);
  });

  it.each([
    ['system', 'light dark'],
    ['light', 'light'],
    ['dark', 'dark'],
  ] as const)('turn the %s theme into the color scheme "%s"', (theme, colorScheme) => {
    const settings = load();
    settings.update({ theme });
    expect(settings.colorScheme()).toBe(colorScheme);
  });

  it('notify whoever depends on them', () => {
    const settings = load();
    const summary = computed(() => `${settings.current().side} ${settings.colorScheme()}`);
    expect(summary()).toBe('bottom light dark');
    settings.update({ side: 'right', theme: 'dark' });
    expect(summary()).toBe('right dark');
  });

  it.each(['{', '', 'undefined', '{"side":'])('start over if %j was stored', (content) => {
    expect(load(content).current()).toEqual(DEFAULTS);
  });

  it.each(['null', '[]', '42', 'true', '""'])(
    'start over if %s was stored, which is JSON but not settings',
    (content) => {
      expect(load(content).current()).toEqual(DEFAULTS);
    },
  );

  it('replace what could not be read by the next change', () => {
    const settings = load('{');
    settings.update({ isOpen: true });
    expect(stored()).toEqual({ ...DEFAULTS, isOpen: true });
  });

  it('survive a storage that cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(load('{"side":"right"}').current()).toEqual(DEFAULTS);
  });

  it('last until the reload if the browser blocks the storage', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const settings = load();
    expect(settings.current()).toEqual(DEFAULTS);
    settings.update({ side: 'right' });
    settings.update({ isOpen: true });
    expect(settings.current()).toEqual({ ...DEFAULTS, side: 'right', isOpen: true });
  });

  it('last until the reload if the storage is full', () => {
    const settings = load();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    settings.update({ theme: 'dark' });
    expect(settings.current().theme).toBe('dark');
    expect(settings.colorScheme()).toBe('dark');
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('work without a window', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: DOCUMENT, useValue: { defaultView: null } }],
    });
    const settings = TestBed.inject(DevtoolsSettings);
    expect(settings.current()).toEqual(DEFAULTS);
    settings.update({ isOpen: true });
    expect(settings.current().isOpen).toBe(true);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it.each([
    ['{"side":"top"}', 'side'],
    ['{"side":null}', 'side'],
    ['{"side":["right"]}', 'side'],
    ['{"theme":"pink"}', 'theme'],
    ['{"theme":0}', 'theme'],
    ['{"size":-5}', 'size'],
    ['{"size":0}', 'size'],
    ['{"size":"big"}', 'size'],
    ['{"size":"300"}', 'size'],
    ['{"size":1e999}', 'size'],
    ['{"size":null}', 'size'],
    ['{"isOpen":"yes"}', 'isOpen'],
    ['{"isOpen":1}', 'isOpen'],
  ] as const)('use the default instead of the invalid %s', (content, field) => {
    expect(load(content).current()[field]).toBe(DEFAULTS[field]);
  });

  it('keep the valid settings that were stored next to an invalid one', () => {
    const content = '{"isOpen":true,"side":"top","size":300,"theme":"dark"}';
    expect(load(content).current()).toEqual({
      ...DEFAULTS,
      isOpen: true,
      size: 300,
      theme: 'dark',
    });
  });

  it.each([1, 0.5, 100_000])('accept a size of %d', (size) => {
    expect(load(JSON.stringify({ size })).current().size).toBe(size);
  });

  it('drop what is not a setting', () => {
    expect(load('{"side":"right","zoom":2}').current()).toEqual({ ...DEFAULTS, side: 'right' });
  });

  it('leave what was stored alone until something changes', () => {
    const settings = load('{"side":"top","theme":"dark"}');
    expect(localStorage.getItem(STORAGE_KEY)).toBe('{"side":"top","theme":"dark"}');
    settings.update({ isOpen: true });
    expect(stored()).toEqual({ ...DEFAULTS, isOpen: true, theme: 'dark' });
  });

  it.each(['"text"', '[1,2]'])('start over if %s was stored', (content) => {
    expect(load(content).current()).toEqual(DEFAULTS);
  });
});

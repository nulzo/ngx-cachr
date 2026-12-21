import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { JSDOM } from 'jsdom';
import { HERE } from './testing.mjs';

const SOURCE = readFileSync(join(HERE, 'version-menu.js'), 'utf8');
const SITE = 'https://docs.test/ngx-cachr/';

const VERSIONS = {
  latest: 'v1.0',
  versions: [
    { name: 'next', path: 'next' },
    { name: '1.0', path: 'v1.0' },
    { name: '0.1', path: 'v0.1' },
  ],
};

/** A page as TypeDoc writes it. `base` leads from the page to the root of its build. */
function typedocPage(base) {
  return `<html data-base="${base}"><head></head><body>
    <header class="tsd-page-toolbar"><div class="tsd-toolbar-contents container">
      <a href="${base}index.html" class="title">ngx-cachr</a>
      <div id="tsd-toolbar-links"><a href="https://github.com/nulzo/ngx-cachr">GitHub</a></div>
    </div></header>
    <div class="container container-main"><p id="outside">Text</p></div>
    <script>${SOURCE}</script>
  </body></html>`;
}

/** A page of the documentation from before TypeDoc, which names its base on the script. */
function plainPage(base, body = '<div class="main-content"><h1>Api</h1></div>') {
  return `<html><head></head><body>${body}<script data-base="${base}">${SOURCE}</script></body></html>`;
}

/**
 * Opens a page of the site and lets the menu start.
 *
 * @param {string} path The page, as a path on the site.
 * @param {object} options
 * @param {string} [options.html] The page. A start page that TypeDoc wrote by default.
 * @param {unknown} [options.versions] What `versions.json` holds, or a function that answers the request.
 * @param {string[]} [options.pages] The pages that exist, as paths on the site.
 */
async function open(path, { html, versions = VERSIONS, pages = [], site = SITE } = {}) {
  const requests = [];
  const dom = new JSDOM(html ?? typedocPage('./'), {
    url: new URL(path, site).href,
    runScripts: 'dangerously',
    beforeParse(window) {
      window.fetch = async (input, { method = 'GET' } = {}) => {
        const url = String(input);
        requests.push(`${method} ${url.replace(site, '')}`);
        if (method === 'HEAD') {
          if (pages === 'offline') throw new TypeError('Failed to fetch');
          return { ok: pages.includes(url.replace(site, '')) };
        }
        if (typeof versions === 'function') return versions();
        return { ok: true, json: async () => versions };
      };
    },
  });
  const { document } = dom.window;
  const page = {
    window: dom.window,
    document,
    requests,
    menu: () => document.querySelector('.version-menu'),
    summary: () => document.querySelector('.version-menu > summary'),
    notice: () => document.querySelector('.version-notice'),
    links: () => [...document.querySelectorAll('.version-menu a')],
    /** Where the links of the menu lead, as paths on the site. */
    targets: () => page.links().map((link) => link.href.replace(site, '')),
    /** Does what a visitor does first: move the pointer over the element, or focus it. */
    async reach(element = page.menu(), type = 'pointerenter') {
      element.dispatchEvent(new dom.window.Event(type, { bubbles: type === 'focusin' }));
      await settle();
    },
  };
  await settle();
  return page;
}

/** Lets every answer that is under way arrive. */
function settle() {
  return new Promise((done) => setTimeout(done, 0));
}

describe('the version menu', () => {
  describe('without a list of versions', () => {
    const answers = {
      'a missing file': () => ({ ok: false, json: async () => VERSIONS }),
      'a failed request': () => {
        throw new TypeError('Failed to fetch');
      },
      'a file that is not JSON': () => ({
        ok: true,
        json: async () => {
          throw new SyntaxError('Unexpected token');
        },
      }),
      'an empty list': () => ({ ok: true, json: async () => ({ latest: null, versions: [] }) }),
      'a list of the wrong kind': () => ({ ok: true, json: async () => ({ versions: 'v1.0' }) }),
      'no list at all': () => ({ ok: true, json: async () => null }),
      'versions without a name or a path': () => ({
        ok: true,
        json: async () => ({ versions: [null, 'v1.0', { name: '1.0' }, { path: 'v1.0' }, {}] }),
      }),
    };
    for (const [name, versions] of Object.entries(answers)) {
      it(`leaves the page as it is, given ${name}`, async () => {
        const page = await open('v1.0/', { versions });
        assert.equal(page.menu(), null);
        assert.equal(page.notice(), null);
        assert.deepEqual(page.requests, ['GET versions.json']);
      });
    }
  });

  describe('the list of versions', () => {
    it('is read from beside the folders of the versions', async () => {
      const page = await open('v1.0/');
      assert.deepEqual(page.requests, ['GET versions.json']);
    });

    it('is found from a page in a folder of a version', async () => {
      const page = await open('v1.0/documents/Guide.html', { html: typedocPage('../') });
      assert.deepEqual(page.requests, ['GET versions.json']);
      assert.equal(page.summary().textContent, '1.0 latest');
    });

    it('is found on a site at the root of its domain', async () => {
      const page = await open('v1.0/classes/Client.html', {
        html: typedocPage('../'),
        site: 'https://docs.test/',
      });
      assert.deepEqual(page.requests, ['GET versions.json']);
      assert.deepEqual(page.targets(), ['next/', 'v1.0/', 'v0.1/']);
    });

    it('skips the entries it cannot read', async () => {
      const page = await open('v1.0/', {
        versions: { latest: 'v1.0', versions: [null, { name: '1.0', path: 'v1.0' }, { name: 2 }] },
      });
      assert.deepEqual(page.targets(), ['v1.0/']);
    });
  });

  describe('in the toolbar', () => {
    it('sits right after the title', async () => {
      const page = await open('v1.0/');
      const title = page.document.querySelector('.tsd-toolbar-contents > .title');
      assert.equal(title.nextElementSibling, page.menu());
      assert.equal(page.menu().tagName, 'DETAILS');
      assert.equal(page.menu().className, 'version-menu');
      assert.equal(page.menu().open, false);
    });

    it('shows the version that is open', async () => {
      const page = await open('v0.1/');
      assert.equal(page.summary().textContent, '0.1');
      assert.equal(page.summary().getAttribute('aria-label'), 'Version: 0.1');
    });

    it('marks the latest release', async () => {
      const page = await open('v1.0/');
      assert.equal(page.summary().textContent, '1.0 latest');
      assert.equal(page.summary().getAttribute('aria-label'), 'Version: 1.0 latest');
      assert.equal(page.summary().querySelector('.version-menu-tag').textContent, 'latest');
    });

    it('marks the version that is not released', async () => {
      const page = await open('next/');
      assert.equal(page.summary().textContent, 'next unreleased');
      assert.equal(page.summary().querySelector('.version-menu-tag').textContent, 'unreleased');
    });

    it('takes latest/ for the latest release', async () => {
      const page = await open('latest/');
      assert.equal(page.summary().textContent, '1.0 latest');
      assert.deepEqual(
        page.links().map((link) => link.getAttribute('aria-current')),
        [null, 'true', null],
      );
    });

    it('lists every version, with a link to its start page', async () => {
      const page = await open('v1.0/');
      assert.deepEqual(
        page.links().map((link) => link.textContent),
        ['next unreleased', '1.0 latest', '0.1'],
      );
      assert.deepEqual(page.targets(), ['next/', 'v1.0/', 'v0.1/']);
      assert.equal(page.document.querySelectorAll('.version-menu > ul > li > a').length, 3);
    });

    it('marks the version that is open in the list', async () => {
      const page = await open('v0.1/');
      assert.deepEqual(
        page.links().map((link) => link.getAttribute('aria-current')),
        [null, null, 'true'],
      );
    });

    it('marks no release as the latest when there is none', async () => {
      const page = await open('next/', {
        versions: { latest: null, versions: [{ name: 'next', path: 'next' }] },
      });
      assert.equal(page.summary().textContent, 'next unreleased');
      assert.deepEqual(
        page.links().map((link) => link.textContent),
        ['next unreleased'],
      );
    });

    it('offers the versions on a page that belongs to none of them', async () => {
      const page = await open('draft/');
      assert.equal(page.summary().textContent, 'Versions');
      assert.equal(page.summary().querySelector('.version-menu-tag'), null);
      assert.deepEqual(page.targets(), ['next/', 'v1.0/', 'v0.1/']);
      assert.equal(page.document.querySelector('[aria-current]'), null);
      assert.equal(page.notice(), null);
    });

    it('shows the name of a version as text', async () => {
      const page = await open('v1.0/', {
        versions: { latest: null, versions: [{ name: '<img src=x>', path: 'v1.0' }] },
      });
      assert.equal(page.summary().textContent, '<img src=x>');
      assert.equal(page.document.querySelector('img'), null);
    });

    it('writes the folder of a version into the link as it must be written in an address', async () => {
      const page = await open('v1.0/', {
        versions: { latest: null, versions: [{ name: 'odd', path: 'a b/..' }] },
      });
      assert.deepEqual(page.targets(), ['a%20b%2F../']);
    });
  });

  describe('the notice', () => {
    it('is absent on the latest release', async () => {
      assert.equal((await open('v1.0/')).notice(), null);
      assert.equal((await open('latest/')).notice(), null);
    });

    it('tells readers of an older version where the latest release is', async () => {
      const page = await open('v0.1/');
      assert.equal(
        page.notice().textContent,
        'You are reading the documentation of version 0.1. Go to the latest release, 1.0.',
      );
      assert.equal(page.notice().getAttribute('role'), 'note');
      assert.equal(page.notice().querySelector('a').href, `${SITE}latest/`);
      assert.equal(page.notice().querySelector('a').textContent, 'Go to the latest release, 1.0');
    });

    it('tells readers of the next version that it is not released', async () => {
      const page = await open('next/');
      assert.equal(
        page.notice().textContent,
        'You are reading the documentation of the next version, which is not released yet. ' +
          'Go to the latest release, 1.0.',
      );
    });

    it('follows the toolbar', async () => {
      const page = await open('next/');
      assert.equal(
        page.document.querySelector('.tsd-page-toolbar').nextElementSibling,
        page.notice(),
      );
    });

    it('is absent while there is no release', async () => {
      const page = await open('next/', {
        versions: { latest: null, versions: [{ name: 'next', path: 'next' }] },
      });
      assert.equal(page.notice(), null);
    });

    it('is absent when the latest release is not in the list', async () => {
      const page = await open('next/', {
        versions: { latest: 'v9.9', versions: [{ name: 'next', path: 'next' }] },
      });
      assert.equal(page.notice(), null);
    });
  });

  describe('the page that is open', () => {
    const html = typedocPage('../');
    const pages = ['next/documents/Guide.html', 'latest/documents/Guide.html'];

    it('is not looked up for the menu until a visitor reaches for it', async () => {
      const page = await open('v1.0/documents/Guide.html', { html, pages });
      assert.deepEqual(page.requests, ['GET versions.json']);
      assert.deepEqual(page.targets(), ['next/', 'v1.0/', 'v0.1/']);
    });

    it('is looked up for the notice at once, which is one tap away', async () => {
      const page = await open('v0.1/documents/Guide.html', { html, pages });
      assert.deepEqual(page.requests, ['GET versions.json', 'HEAD latest/documents/Guide.html']);
      assert.equal(page.notice().querySelector('a').href, `${SITE}latest/documents/Guide.html`);
      assert.deepEqual(page.targets(), ['next/', 'v1.0/', 'v0.1/']);
    });

    it('leaves the notice at the start page of a release that has no such page', async () => {
      const page = await open('v0.1/documents/Guide.html', { html, pages: [] });
      assert.equal(page.notice().querySelector('a').href, `${SITE}latest/`);
    });

    it('is linked in the versions that have it', async () => {
      const page = await open('v0.1/documents/Guide.html', { html, pages });
      await page.reach();

      assert.deepEqual(page.targets(), [
        'next/documents/Guide.html',
        'v1.0/',
        'v0.1/documents/Guide.html',
      ]);
      assert.equal(page.notice().querySelector('a').href, `${SITE}latest/documents/Guide.html`);
    });

    it('is asked for without loading it, and not at all in the version that is open', async () => {
      const page = await open('v0.1/documents/Guide.html', { html, pages });
      await page.reach();

      assert.deepEqual(page.requests.slice(1).sort(), [
        'HEAD latest/documents/Guide.html',
        'HEAD next/documents/Guide.html',
        'HEAD v1.0/documents/Guide.html',
      ]);
    });

    it('keeps the place on the page', async () => {
      const page = await open('v0.1/documents/Guide.html?query#install', { html, pages });
      await page.reach();

      assert.deepEqual(page.targets(), [
        'next/documents/Guide.html#install',
        'v1.0/',
        'v0.1/documents/Guide.html#install',
      ]);
    });

    it('is looked up once', async () => {
      const page = await open('v0.1/documents/Guide.html', { html, pages });
      await page.reach();
      await page.reach();
      await page.reach(page.links()[0], 'focusin');

      assert.equal(page.requests.length, 4);
    });

    it('is looked up when a visitor reaches the menu with the keyboard', async () => {
      const page = await open('v0.1/documents/Guide.html', { html, pages });
      await page.reach(page.summary(), 'focusin');
      assert.equal(page.targets()[0], 'next/documents/Guide.html');
    });

    it('leaves the links at the start pages when the lookups fail', async () => {
      const page = await open('v0.1/documents/Guide.html', { html, pages: 'offline' });
      await page.reach();

      assert.deepEqual(page.targets(), ['next/', 'v1.0/', 'v0.1/documents/Guide.html']);
      assert.equal(page.notice().querySelector('a').href, `${SITE}latest/`);
    });

    it('is looked up in the folder of the latest release when latest/ is open', async () => {
      const page = await open('latest/documents/Guide.html', {
        html,
        pages: ['v1.0/documents/Guide.html'],
      });
      await page.reach();

      assert.deepEqual(page.targets(), ['next/', 'v1.0/documents/Guide.html', 'v0.1/']);
    });

    for (const path of ['v0.1/', 'v0.1/index.html']) {
      it(`needs no lookup on the start page, ${path}`, async () => {
        const page = await open(path, { pages: ['next/index.html'] });
        await page.reach();

        assert.deepEqual(page.requests, ['GET versions.json']);
        assert.deepEqual(page.targets(), ['next/', 'v1.0/', 'v0.1/']);
      });
    }
  });

  describe('closes', () => {
    it('when a visitor clicks elsewhere', async () => {
      const page = await open('v1.0/');
      page.menu().open = true;
      page.document.querySelector('#outside').click();
      assert.equal(page.menu().open, false);
    });

    it('when a visitor clicks into an embedded demo, which takes the focus', async () => {
      const page = await open('v1.0/');
      page.menu().open = true;
      page.window.dispatchEvent(new page.window.Event('blur'));
      assert.equal(page.menu().open, false);
    });

    it('but not when a visitor clicks in it', async () => {
      const page = await open('v1.0/');
      page.menu().open = true;
      page.document.querySelector('.version-menu > ul').click();
      assert.equal(page.menu().open, true);
    });

    it('on Escape, and hands the focus back', async () => {
      const page = await open('v1.0/');
      let focused = 0;
      page.summary().focus = () => focused++;
      page.menu().open = true;
      page
        .links()[0]
        .dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

      assert.equal(page.menu().open, false);
      assert.equal(focused, 1);
    });

    it('on no other key', async () => {
      const page = await open('v1.0/');
      page.menu().open = true;
      page
        .links()[0]
        .dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      assert.equal(page.menu().open, true);
    });

    it('and ignores Escape while it is closed', async () => {
      const page = await open('v1.0/');
      let focused = 0;
      page.summary().focus = () => focused++;
      page
        .summary()
        .dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.equal(focused, 0);
    });
  });

  describe('on a page that TypeDoc did not write', () => {
    it('sits above the content, below the notice', async () => {
      const page = await open('v0.1/Api.html', { html: plainPage('./') });
      const content = page.document.querySelector('.main-content');

      assert.deepEqual(
        [...content.children].map((element) => element.className || element.tagName),
        ['version-notice', 'version-menu version-menu-inline', 'H1'],
      );
      assert.equal(page.summary().textContent, '0.1');
    });

    it('sits at the top of a page that has no content area', async () => {
      const page = await open('v0.1/Api.html', { html: plainPage('./', '<h1>Api</h1>') });
      assert.deepEqual(
        [...page.document.body.children].slice(0, 3).map((element) => element.tagName),
        ['P', 'DETAILS', 'H1'],
      );
    });

    it('learns from its script where the root of the version is', async () => {
      const page = await open('v0.1/guides/deep/Start.html', {
        html: plainPage('../../'),
        pages: ['next/guides/deep/Start.html'],
      });
      await page.reach();

      assert.deepEqual(page.requests.slice(0, 1), ['GET versions.json']);
      assert.equal(page.summary().textContent, '0.1');
      assert.deepEqual(page.targets(), [
        'next/guides/deep/Start.html',
        'v1.0/',
        'v0.1/guides/deep/Start.html',
      ]);
    });

    it('takes the folder of the page for the root when nothing says otherwise', async () => {
      const page = await open('v0.1/Api.html', {
        html: `<html><head></head><body><script>${SOURCE}</script></body></html>`,
      });
      assert.equal(page.summary().textContent, '0.1');
    });
  });
});

import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  LATEST,
  MANIFEST,
  MENU_ASSETS,
  NEXT,
  SiteError,
  adopt,
  hasUnversionedRoot,
  parseVersion,
  publish,
  readManifest,
} from './site.mjs';
import { HERE, page, useWorkspace } from './testing.mjs';

const workspace = useWorkspace();
const { write, build, read, list } = workspace;

/** Publishes a build whose start page shows the version it was built for. */
function release(version, files) {
  return publish({ site: workspace.site, build: build(version, files), version });
}

/** A site as it was before it had versions: pages at the root. */
function unversionedSite(files = {}) {
  return write(workspace.site, {
    '.nojekyll': '',
    'index.html': page('old start'),
    'Api.html': page('old api'),
    'styles/site.css': 'body {}',
    ...files,
  });
}

function manifest() {
  return JSON.parse(read(MANIFEST));
}

describe('parseVersion', () => {
  it('knows the documentation of the main branch', () => {
    assert.deepEqual(parseVersion('next'), { name: 'next', path: 'next', isRelease: false });
  });

  for (const [version, name] of [
    ['1.2.3', '1.2'],
    ['v1.2.3', '1.2'],
    ['0.1.0', '0.1'],
    ['10.20.30', '10.20'],
    ['01.02.3', '1.2'],
  ]) {
    it(`files ${version} under its minor version`, () => {
      assert.deepEqual(parseVersion(version), { name, path: `v${name}`, isRelease: true });
    });
  }

  for (const version of ['1.0.0-alpha.0', 'v1.0.0-rc.1', '1.0.0+build.5', '2.0.0-0']) {
    it(`refuses the pre-release ${version}`, () => {
      assert.throws(() => parseVersion(version), {
        name: 'Error',
        message: `"${version}" is a pre-release. Pre-releases have no folder of their own: next/ documents them.`,
      });
      assert.throws(() => parseVersion(version), SiteError);
    });
  }

  for (const version of [
    '',
    '1.0',
    'v1',
    'main',
    'latest',
    '1.0.0.0',
    ' 1.0.0',
    '1.0.0 ',
    '1.x.0',
  ]) {
    it(`refuses "${version}"`, () => {
      assert.throws(() => parseVersion(version), {
        message: `Expected "next" or a version such as 1.2.3, but got "${version}".`,
      });
      assert.throws(() => parseVersion(version), SiteError);
    });
  }
});

describe('readManifest', () => {
  it('finds no versions on a site without a list', () => {
    assert.deepEqual(readManifest(workspace.site), { latest: null, versions: [] });
  });

  it('reads the versions and the latest release', () => {
    write(workspace.site, {
      [MANIFEST]: JSON.stringify({ latest: 'v1.0', versions: [{ name: '1.0', path: 'v1.0' }] }),
    });
    assert.deepEqual(readManifest(workspace.site), {
      latest: 'v1.0',
      versions: [{ name: '1.0', path: 'v1.0' }],
    });
  });

  it('keeps the name and the path of a version, and nothing else', () => {
    write(workspace.site, {
      [MANIFEST]: JSON.stringify({ versions: [{ name: '1.0', path: 'v1.0', extra: true }] }),
    });
    assert.deepEqual(readManifest(workspace.site), {
      latest: null,
      versions: [{ name: '1.0', path: 'v1.0' }],
    });
  });

  it('takes a latest release that is not a text for none', () => {
    write(workspace.site, { [MANIFEST]: JSON.stringify({ latest: 3, versions: [] }) });
    assert.equal(readManifest(workspace.site).latest, null);
  });

  it('refuses a list that is not JSON', () => {
    write(workspace.site, { [MANIFEST]: '{ "versions": [' });
    assert.throws(() => readManifest(workspace.site), SiteError);
    assert.throws(() => readManifest(workspace.site), /versions\.json is not valid JSON\.$/);
  });

  for (const content of ['{}', '[]', 'null', '{ "versions": "v1.0" }']) {
    it(`refuses a list without versions: ${content}`, () => {
      write(workspace.site, { [MANIFEST]: content });
      assert.throws(() => readManifest(workspace.site), SiteError);
      assert.throws(() => readManifest(workspace.site), /versions\.json lists no versions\.$/);
    });
  }
});

describe('publish', () => {
  describe('the main branch', () => {
    it('starts a site with next/', () => {
      const result = release('next', { 'documents/Guide.html': page('guide') });

      assert.deepEqual(list(), ['.nojekyll', 'index.html', 'next', 'versions.json']);
      assert.equal(read('next/index.html'), page('next'));
      assert.equal(read('next/documents/Guide.html'), page('guide'));
      assert.deepEqual(manifest(), { latest: null, versions: [{ name: 'next', path: 'next' }] });
      assert.deepEqual(result, {
        path: 'next',
        latest: null,
        isLatest: false,
        hasUnversionedRoot: false,
      });
    });

    it('sends visitors of the root to next/ while there is no release', () => {
      release('next');
      assert.match(read('index.html'), /<meta http-equiv="refresh" content="0; url=next\/" \/>/);
      assert.match(read('index.html'), /location\.replace\("next\/" \+ location\.search/);
    });

    it('replaces the earlier build, and leaves no file of it behind', () => {
      release('next', { 'Old.html': page('old') });
      publish({ site: workspace.site, build: build('newer'), version: 'next' });

      assert.equal(read('next/index.html'), page('newer'));
      assert.deepEqual(list('next'), ['index.html']);
      assert.deepEqual(manifest().versions, [{ name: 'next', path: 'next' }]);
    });

    it('leaves the releases as they are', () => {
      release('1.0.0');
      release('next');

      assert.equal(read('v1.0/index.html'), page('1.0.0'));
      assert.equal(read('latest/index.html'), page('1.0.0'));
      assert.equal(manifest().latest, 'v1.0');
      assert.match(read('index.html'), /url=latest\//);
    });

    it('writes the list as text that ends with a line break', () => {
      release('next');
      assert.equal(
        read(MANIFEST),
        `{\n  "latest": null,\n  "versions": [\n    {\n      "name": "next",\n      "path": "next"\n    }\n  ]\n}\n`,
      );
    });
  });

  describe('a release', () => {
    it('gets the folder of its minor version, and latest/ with it', () => {
      const result = release('1.0.0', { 'assets/main.js': 'main()' });

      assert.deepEqual(list(), ['.nojekyll', 'index.html', 'latest', 'v1.0', 'versions.json']);
      assert.equal(read('v1.0/index.html'), page('1.0.0'));
      assert.equal(read('v1.0/assets/main.js'), 'main()');
      assert.equal(read('latest/index.html'), page('1.0.0'));
      assert.equal(read('latest/assets/main.js'), 'main()');
      assert.deepEqual(manifest(), { latest: 'v1.0', versions: [{ name: '1.0', path: 'v1.0' }] });
      assert.deepEqual(result, {
        path: 'v1.0',
        latest: 'v1.0',
        isLatest: true,
        hasUnversionedRoot: false,
      });
    });

    it('sends visitors of the root to latest/', () => {
      release('next');
      release('1.0.0');
      assert.match(read('index.html'), /<meta http-equiv="refresh" content="0; url=latest\/" \/>/);
      assert.match(read('index.html'), /<link rel="canonical" href="latest\/" \/>/);
      assert.doesNotMatch(read('index.html'), /next\//);
    });

    it('accepts the name of its tag', () => {
      release('v2.3.4');
      assert.deepEqual(manifest(), { latest: 'v2.3', versions: [{ name: '2.3', path: 'v2.3' }] });
    });

    it('is replaced by a patch release, in its folder and in latest/', () => {
      release('1.0.0', { 'Removed.html': page('removed') });
      release('1.0.1', { 'Added.html': page('added') });

      for (const folder of ['v1.0', 'latest']) {
        assert.equal(read(`${folder}/index.html`), page('1.0.1'));
        assert.deepEqual(list(folder), ['Added.html', 'index.html']);
      }
      assert.deepEqual(manifest().versions, [{ name: '1.0', path: 'v1.0' }]);
    });

    it('takes latest/ over from an older release', () => {
      release('1.0.0', { 'Old.html': page('old') });
      const result = release('1.1.0');

      assert.equal(result.isLatest, true);
      assert.equal(manifest().latest, 'v1.1');
      assert.equal(read('latest/index.html'), page('1.1.0'));
      assert.deepEqual(list('latest'), ['index.html']);
      assert.equal(read('v1.0/index.html'), page('1.0.0'));
      assert.equal(read('v1.0/Old.html'), page('old'));
    });

    it('leaves latest/ alone when it is a patch of an older version', () => {
      release('1.0.0');
      release('2.0.0');
      const result = release('1.0.5');

      assert.deepEqual(result, {
        path: 'v1.0',
        latest: 'v2.0',
        isLatest: false,
        hasUnversionedRoot: false,
      });
      assert.equal(read('v1.0/index.html'), page('1.0.5'));
      assert.equal(read('latest/index.html'), page('2.0.0'));
      assert.equal(manifest().latest, 'v2.0');
    });

    it('lists next first, and the releases from the newest to the oldest', () => {
      for (const version of ['1.9.0', '0.1.1', 'next', '1.10.0', '2.0.0', '1.0.0', '1.9.3']) {
        release(version);
      }
      assert.deepEqual(
        manifest().versions.map(({ path }) => path),
        ['next', 'v2.0', 'v1.10', 'v1.9', 'v1.0', 'v0.1'],
      );
      assert.deepEqual(
        manifest().versions.map(({ name }) => name),
        ['next', '2.0', '1.10', '1.9', '1.0', '0.1'],
      );
      assert.equal(manifest().latest, 'v2.0');
    });

    it('keeps a version that someone added to the list by hand, after the releases', () => {
      release('1.0.0');
      write(workspace.site, {
        [MANIFEST]: JSON.stringify({
          latest: 'v1.0',
          versions: [
            { name: 'archive', path: 'archive' },
            { name: '1.0', path: 'v1.0' },
          ],
        }),
      });
      release('next');
      release('1.1.0');

      assert.deepEqual(
        manifest().versions.map(({ path }) => path),
        ['next', 'v1.1', 'v1.0', 'archive'],
      );
      assert.equal(manifest().latest, 'v1.1');
    });

    it('brings latest/ back when it is missing', () => {
      release('1.0.0');
      rmSync(join(workspace.site, LATEST), { recursive: true });
      release('next');

      assert.equal(read('latest/index.html'), page('1.0.0'));
    });
  });

  describe('the root of the site', () => {
    it('keeps a .nojekyll file that is there', () => {
      write(workspace.site, { '.nojekyll': 'keep' });
      release('next');
      assert.equal(read('.nojekyll'), 'keep');
    });

    it('keeps the files that belong to no version', () => {
      write(workspace.site, { CNAME: 'docs.example.com', '.git/HEAD': 'ref: refs/heads/gh-pages' });
      release('1.0.0');
      release('next');

      assert.equal(read('CNAME'), 'docs.example.com');
      assert.equal(read('.git/HEAD'), 'ref: refs/heads/gh-pages');
    });

    it('keeps the start page of a site without versions', () => {
      unversionedSite();
      const result = release('next');

      assert.equal(result.hasUnversionedRoot, true);
      assert.equal(read('index.html'), page('old start'));
      assert.equal(read('Api.html'), page('old api'));
      assert.equal(read('next/index.html'), page('next'));
      assert.deepEqual(manifest(), { latest: null, versions: [{ name: 'next', path: 'next' }] });
    });

    it('keeps that start page after a release, too', () => {
      unversionedSite();
      const result = release('1.0.0');

      assert.equal(result.hasUnversionedRoot, true);
      assert.equal(read('index.html'), page('old start'));
      assert.equal(read('latest/index.html'), page('1.0.0'));
    });
  });

  describe('a build that is not there', () => {
    it('is refused', () => {
      const missing = join(workspace.root, 'missing');
      assert.throws(
        () => publish({ site: workspace.site, build: missing, version: 'next' }),
        (error) =>
          error instanceof SiteError &&
          error.message === `${missing} holds no documentation. Run "npm run docs:build" first.`,
      );
      assert.equal(existsSync(workspace.site), false);
    });

    it('is refused when the folder has no start page', () => {
      const empty = write(join(workspace.root, 'empty'), { 'assets/main.js': '' });
      assert.throws(
        () => publish({ site: workspace.site, build: empty, version: 'next' }),
        SiteError,
      );
    });

    it('is refused before anything changes when the version is wrong', () => {
      release('1.0.0');
      const before = read(MANIFEST);
      assert.throws(
        () => publish({ site: workspace.site, build: build('rc'), version: '1.1.0-rc.1' }),
        /pre-release/,
      );
      assert.equal(read(MANIFEST), before);
      assert.deepEqual(list(), ['.nojekyll', 'index.html', 'latest', 'v1.0', 'versions.json']);
    });
  });
});

describe('adopt', () => {
  it('moves the site at the root into the folder of its version', () => {
    unversionedSite();
    const result = adopt({ site: workspace.site, version: '0.1.1' });

    assert.deepEqual(result, {
      path: 'v0.1',
      latest: 'v0.1',
      isLatest: true,
      hasUnversionedRoot: false,
      pages: 2,
    });
    assert.deepEqual(list('v0.1'), ['Api.html', 'index.html', 'styles', ...MENU_ASSETS].sort());
    assert.equal(read('v0.1/styles/site.css'), 'body {}');
    assert.deepEqual(manifest(), { latest: 'v0.1', versions: [{ name: '0.1', path: 'v0.1' }] });
  });

  it('leaves at the root what belongs to the site as a whole', () => {
    unversionedSite({ CNAME: 'docs.example.com', '.git/HEAD': 'head', '.github/x.yml': 'x' });
    release('next');
    adopt({ site: workspace.site, version: '0.1.1' });

    assert.deepEqual(list(), [
      '.git',
      '.github',
      '.nojekyll',
      'Api.html',
      'CNAME',
      'index.html',
      'latest',
      'next',
      'v0.1',
      'versions.json',
    ]);
    assert.equal(read('next/index.html'), page('next'));
    assert.equal(existsSync(join(workspace.site, 'styles')), false);
  });

  it('gives every page the version menu', () => {
    unversionedSite();
    adopt({ site: workspace.site, version: '0.1.1' });

    const tags =
      '<link rel="stylesheet" href="./version-menu.css">' +
      '<script defer src="./version-menu.js" data-base="./"></script>';
    assert.equal(
      read('v0.1/index.html'),
      `<html><head><title>old start</title>${tags}</head><body>old start</body></html>`,
    );
    assert.equal(
      read('v0.1/Api.html'),
      `<html><head><title>old api</title>${tags}</head><body>old api</body></html>`,
    );
  });

  it('ships the files of the menu with the pages', () => {
    unversionedSite();
    adopt({ site: workspace.site, version: '0.1.1' });

    for (const asset of MENU_ASSETS) {
      assert.equal(read(`v0.1/${asset}`), readFileSync(join(HERE, asset), 'utf8'));
    }
  });

  it('tells a page in a folder where the root of its version is', () => {
    unversionedSite({ 'guides/deep/Start.html': page('deep') });
    adopt({ site: workspace.site, version: '0.1.1' });

    assert.match(
      read('v0.1/guides/deep/Start.html'),
      /<link rel="stylesheet" href="\.\.\/\.\.\/version-menu\.css"><script defer src="\.\.\/\.\.\/version-menu\.js" data-base="\.\.\/\.\.\/"><\/script><\/head>/,
    );
  });

  it('finds the end of the head however it is written', () => {
    unversionedSite({ 'Loud.html': '<HTML><HEAD></HEAD><BODY></BODY></HTML>' });
    adopt({ site: workspace.site, version: '0.1.1' });
    assert.match(read('v0.1/Loud.html'), /data-base="\.\/"><\/script><\/HEAD>/);
  });

  it('leaves a page without a head as it is', () => {
    unversionedSite({ 'Fragment.html': '<p>part of a page</p>' });
    adopt({ site: workspace.site, version: '0.1.1' });
    assert.equal(read('v0.1/Fragment.html'), '<p>part of a page</p>');
  });

  it('leaves files that are not pages as they are', () => {
    unversionedSite({ 'data/search.json': '{"head": "</head>"}' });
    adopt({ site: workspace.site, version: '0.1.1' });
    assert.equal(read('v0.1/data/search.json'), '{"head": "</head>"}');
  });

  it('leaves a redirect where every page used to be', () => {
    unversionedSite({ 'guides/deep/Start.html': page('deep'), 'My page.html': page('mine') });
    const result = adopt({ site: workspace.site, version: '0.1.1' });

    assert.equal(result.pages, 4);
    assert.match(
      read('Api.html'),
      /<meta http-equiv="refresh" content="0; url=v0\.1\/Api\.html" \/>/,
    );
    assert.match(read('Api.html'), /<link rel="canonical" href="v0\.1\/Api\.html" \/>/);
    assert.match(
      read('Api.html'),
      /location\.replace\("v0\.1\/Api\.html" \+ location\.search \+ location\.hash\)/,
    );
    assert.match(read('My page.html'), /url=v0\.1\/My%20page\.html"/);
    assert.match(
      read('guides/deep/Start.html'),
      /url=\.\.\/\.\.\/v0\.1\/guides\/deep\/Start\.html"/,
    );
  });

  it('sends visitors of the root to latest/', () => {
    unversionedSite();
    adopt({ site: workspace.site, version: '0.1.1' });

    assert.match(read('index.html'), /url=latest\//);
    assert.equal(read('latest/index.html'), read('v0.1/index.html'));
    assert.equal(hasUnversionedRoot(workspace.site), false);
  });

  it('is older than a release that is on the site already', () => {
    unversionedSite();
    release('next');
    release('1.0.0');
    const result = adopt({ site: workspace.site, version: '0.1.1' });

    assert.equal(result.isLatest, false);
    assert.equal(result.latest, 'v1.0');
    assert.equal(read('latest/index.html'), page('1.0.0'));
    assert.match(read('index.html'), /url=latest\//);
    assert.deepEqual(
      manifest().versions.map(({ path }) => path),
      ['next', 'v1.0', 'v0.1'],
    );
  });

  it('lets later releases be published as usual', () => {
    unversionedSite();
    adopt({ site: workspace.site, version: '0.1.1' });
    release('next');
    const result = release('1.0.0');

    assert.equal(result.hasUnversionedRoot, false);
    assert.equal(read('latest/index.html'), page('1.0.0'));
    assert.match(read('Api.html'), /url=v0\.1\/Api\.html"/);
    assert.match(read('v0.1/index.html'), /old start/);
  });

  describe('refuses', () => {
    it('to run twice', () => {
      unversionedSite();
      adopt({ site: workspace.site, version: '0.1.1' });
      assert.throws(
        () => adopt({ site: workspace.site, version: '0.1.1' }),
        (error) => error instanceof SiteError && error.message === 'v0.1/ is on the site already.',
      );
    });

    it('a version whose folder is taken', () => {
      unversionedSite();
      release('1.0.0');
      const before = list();
      assert.throws(() => adopt({ site: workspace.site, version: '1.0.3' }), /v1\.0\/ is on the/);
      assert.deepEqual(list(), before);
      assert.equal(read('index.html'), page('old start'));
    });

    it('a site whose root has no pages', () => {
      release('next');
      assert.throws(
        () => adopt({ site: workspace.site, version: '0.1.1' }),
        (error) =>
          error instanceof SiteError &&
          error.message.endsWith('has no unversioned site at its root, so nothing would move.'),
      );
      assert.deepEqual(list(), ['.nojekyll', 'index.html', 'next', 'versions.json']);
    });

    it('an empty site', () => {
      write(workspace.site, { '.nojekyll': '' });
      assert.throws(() => adopt({ site: workspace.site, version: '0.1.1' }), SiteError);
    });

    for (const version of ['next', '1.0.0-rc.1', 'latest']) {
      it(`the version ${version}`, () => {
        unversionedSite();
        assert.throws(() => adopt({ site: workspace.site, version }), SiteError);
        assert.equal(read('index.html'), page('old start'));
        assert.equal(existsSync(join(workspace.site, NEXT)), false);
      });
    }
  });
});

describe('hasUnversionedRoot', () => {
  it('is false for a folder that does not exist', () => {
    assert.equal(hasUnversionedRoot(workspace.site), false);
  });

  it('is false for a site without a start page', () => {
    write(workspace.site, { 'Api.html': page('api') });
    assert.equal(hasUnversionedRoot(workspace.site), false);
  });

  it('is true for a start page that belongs to no version', () => {
    unversionedSite();
    assert.equal(hasUnversionedRoot(workspace.site), true);
  });

  it('is false for the start page that sends visitors to a version', () => {
    release('next');
    assert.equal(hasUnversionedRoot(workspace.site), false);
  });
});

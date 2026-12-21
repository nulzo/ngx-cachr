/**
 * The layout of the published documentation site, and the steps that change it.
 *
 *   versions.json   the versions on the site, newest first, and which one is the latest release
 *   next/           built from the main branch
 *   v1.0/           one folder for every minor version; a patch release replaces its folder
 *   latest/         a copy of the newest release, for links that should not go out of date
 *   index.html      sends visitors to latest/
 *
 * Every function here works on a folder that holds the site, which is a checkout of the
 * `gh-pages` branch when the site is deployed.
 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The file that lists the versions. The version menu reads it in the browser. */
export const MANIFEST = 'versions.json';
/** The folder that follows the newest release. */
export const LATEST = 'latest';
/** The folder, and the name, of the documentation built from the main branch. */
export const NEXT = 'next';
/** The files of the version menu. TypeDoc bundles them into its own builds. */
export const MENU_ASSETS = ['version-menu.js', 'version-menu.css'];

const HERE = dirname(fileURLToPath(import.meta.url));
const INDEX = 'index.html';
const RELEASE = /^v?(\d+)\.(\d+)\.(\d+)$/;
const PRE_RELEASE = /^v?\d+\.\d+\.\d+[-+]/;
const RELEASE_FOLDER = /^v(\d+)\.(\d+)$/;
/** Tells a page that this module wrote from one that belongs to an unversioned site. */
const REDIRECT_MARK = '<meta name="docs-site" content="redirect" />';
/** What stays at the root when an unversioned site moves into a folder of its own. */
const ROOT_FILES = ['.git', '.github', '.nojekyll', 'CNAME', MANIFEST, LATEST];

/** A problem with the input, to be reported without a stack trace. */
export class SiteError extends Error {}

/**
 * Tells where a version lives on the site.
 *
 * @param {string} version `next`, or a release such as `1.2.3` or `v1.2.3`.
 * @returns {{ name: string, path: string, isRelease: boolean }}
 */
export function parseVersion(version) {
  if (version === NEXT) return { name: NEXT, path: NEXT, isRelease: false };
  const match = RELEASE.exec(version);
  if (match) {
    const name = `${Number(match[1])}.${Number(match[2])}`;
    return { name, path: `v${name}`, isRelease: true };
  }
  throw new SiteError(
    PRE_RELEASE.test(version)
      ? `"${version}" is a pre-release. Pre-releases have no folder of their own: ${NEXT}/ documents them.`
      : `Expected "${NEXT}" or a version such as 1.2.3, but got "${version}".`,
  );
}

/**
 * Reads the list of versions on a site. A site without one has no versions yet.
 *
 * @param {string} site
 * @returns {{ latest: string | null, versions: { name: string, path: string }[] }}
 */
export function readManifest(site) {
  const file = join(site, MANIFEST);
  if (!existsSync(file)) return { latest: null, versions: [] };
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new SiteError(`${file} is not valid JSON.`);
  }
  if (!Array.isArray(manifest?.versions)) throw new SiteError(`${file} lists no versions.`);
  return {
    latest: typeof manifest.latest === 'string' ? manifest.latest : null,
    versions: manifest.versions.map(({ name, path }) => ({ name, path })),
  };
}

/**
 * Puts a build of the documentation on the site, in place of an earlier build of that version.
 *
 * @param {{ site: string, build: string, version: string }} options
 */
export function publish({ site, build, version }) {
  const target = parseVersion(version);
  if (!existsSync(join(build, INDEX))) {
    throw new SiteError(`${build} holds no documentation. Run "npm run docs:build" first.`);
  }
  mkdirSync(site, { recursive: true });
  replace(build, join(site, target.path));
  return register(site, target);
}

/**
 * Files the unversioned site at the root under a version of its own, gives its pages the version
 * menu, and leaves a redirect behind for every page that moved.
 *
 * @param {{ site: string, version: string }} options
 */
export function adopt({ site, version }) {
  const target = parseVersion(version);
  if (!target.isRelease) throw new SiteError(`Only a release can take over the site at the root.`);
  const folder = join(site, target.path);
  if (existsSync(folder)) throw new SiteError(`${target.path}/ is on the site already.`);
  if (!hasUnversionedRoot(site)) {
    throw new SiteError(`${site} has no unversioned site at its root, so nothing would move.`);
  }

  const kept = new Set([...ROOT_FILES, ...readManifest(site).versions.map(({ path }) => path)]);
  const moving = readdirSync(site).filter((name) => !kept.has(name));
  mkdirSync(folder);
  for (const name of moving) renameSync(join(site, name), join(folder, name));
  for (const asset of MENU_ASSETS) copyFileSync(join(HERE, asset), join(folder, asset));

  const pages = pagesIn(folder);
  for (const page of pages) {
    const file = join(folder, page);
    const depth = page.split('/').length - 1;
    writeFileSync(file, withMenu(readFileSync(file, 'utf8'), '../'.repeat(depth) || './'));
    if (page === INDEX) continue;
    mkdirSync(dirname(join(site, page)), { recursive: true });
    writeFileSync(
      join(site, page),
      redirectPage(`${'../'.repeat(depth)}${target.path}/${encodeURI(page)}`),
    );
  }
  return { ...register(site, target), pages: pages.length };
}

/** Whether the root of the site holds pages that are not part of any version. */
export function hasUnversionedRoot(site) {
  const index = join(site, INDEX);
  return existsSync(index) && !readFileSync(index, 'utf8').includes(REDIRECT_MARK);
}

/** Lists a version that is in its folder, and brings everything that depends on the list up to date. */
function register(site, target) {
  const versions = [
    ...readManifest(site).versions.filter(({ path }) => path !== target.path),
    { name: target.name, path: target.path },
  ].sort((a, b) => compare(rank(b), rank(a)));
  const latest = versions.find(({ path }) => RELEASE_FOLDER.test(path))?.path ?? null;

  if (latest !== null && (latest === target.path || !existsSync(join(site, LATEST)))) {
    replace(join(site, latest), join(site, LATEST));
  }
  writeFileSync(join(site, MANIFEST), `${JSON.stringify({ latest, versions }, null, 2)}\n`);
  // Without this file, GitHub Pages leaves out every file whose name starts with an underscore.
  if (!existsSync(join(site, '.nojekyll'))) writeFileSync(join(site, '.nojekyll'), '');
  // The start page of an unversioned site stays until that site has been filed under a version.
  const isUnversioned = hasUnversionedRoot(site);
  if (!isUnversioned) {
    writeFileSync(join(site, INDEX), redirectPage(`${latest === null ? NEXT : LATEST}/`));
  }

  return {
    path: target.path,
    latest,
    isLatest: latest === target.path,
    hasUnversionedRoot: isUnversioned,
  };
}

/** Orders `next` before every release, and releases by their numbers. */
function rank({ path }) {
  if (path === NEXT) return [Infinity, 0];
  const match = RELEASE_FOLDER.exec(path);
  return match ? [Number(match[1]), Number(match[2])] : [-1, 0];
}

function compare(a, b) {
  return a[0] - b[0] || a[1] - b[1];
}

function replace(from, to) {
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
}

/** Every page below a folder, as a path with forward slashes. */
function pagesIn(folder, prefix = '') {
  return readdirSync(join(folder, prefix), { withFileTypes: true }).flatMap((entry) => {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory()) return pagesIn(folder, `${path}/`);
    return path.endsWith('.html') ? [path] : [];
  });
}

/** Adds the version menu to a page. `base` leads from the page to the root of its version. */
function withMenu(html, base) {
  const head = html.search(/<\/head>/i);
  if (head === -1) return html;
  const [script, styles] = MENU_ASSETS;
  const tags =
    `<link rel="stylesheet" href="${base}${styles}">` +
    `<script defer src="${base}${script}" data-base="${base}"></script>`;
  return html.slice(0, head) + tags + html.slice(head);
}

function redirectPage(to) {
  const href = to.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Redirecting…</title>
    ${REDIRECT_MARK}
    <meta http-equiv="refresh" content="0; url=${href}" />
    <link rel="canonical" href="${href}" />
    <script>
      location.replace(${JSON.stringify(to).replaceAll('<', '\\u003c')} + location.search + location.hash);
    </script>
  </head>
  <body>
    <p><a href="${href}">This page has moved.</a></p>
  </body>
</html>
`;
}

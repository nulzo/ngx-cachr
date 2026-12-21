/**
 * Builds the documentation site as it would be after a deploy, and serves it on this machine.
 *
 * It starts from the site that is published now, puts the build of this checkout on it as
 * `next`, and serves the result. Nothing leaves this machine.
 *
 *   npm run docs:build
 *   npm run docs:preview -- --as 1.0.0
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from './cli.mjs';
import { serve } from './serve.mjs';
import { NEXT, SiteError, adopt, hasUnversionedRoot, publish, readManifest } from './site.mjs';

const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLISHED = 'origin/gh-pages';

const USAGE = `Usage: npm run docs:preview -- [options]

  --as <1.2.3>      also publish the build as this release, to see the site after a release
  --adopt <1.2.3>   file the unversioned documentation at the root of the site under this version
  --from <folder>   the site to start from, instead of the ${PUBLISHED} branch
  --build <folder>  the documentation to publish, generated-docs by default
  --out <folder>    where to put the site, a new temporary folder by default
  --port <number>   4173 by default
  --no-server       put the site together without serving it`;

await main(
  USAGE,
  {
    as: { type: 'string' },
    adopt: { type: 'string' },
    from: { type: 'string' },
    build: { type: 'string', default: join(REPOSITORY, 'generated-docs') },
    out: { type: 'string' },
    port: { type: 'string', default: '4173' },
    'no-server': { type: 'boolean', default: false },
  },
  async (values) => {
    const site = emptyFolder(values.out);
    if (values.from) cpSync(values.from, site, { recursive: true });
    else exportPublished(site);

    if (hasUnversionedRoot(site)) {
      if (values.adopt) adopt({ site, version: values.adopt });
      else console.log('The site has documentation without a version. See it filed with --adopt.');
    }
    publish({ site, build: values.build, version: NEXT });
    if (values.as) publish({ site, build: values.build, version: values.as });

    const { latest, versions } = readManifest(site);
    console.log(`Put the site together in ${site}`);
    for (const { name, path } of versions) {
      console.log(`  ${path}/  ${name}${path === latest ? ' (latest)' : ''}`);
    }
    if (values['no-server']) return;
    const { url } = await serve(site, Number(values.port));
    console.log(`\nServing it at ${url}  (stop with Ctrl+C)`);
  },
);

function emptyFolder(path) {
  if (!path) return mkdtempSync(join(tmpdir(), 'docs-site-'));
  const folder = resolve(path);
  if (existsSync(folder) && readdirSync(folder).length > 0) {
    throw new SiteError(`${folder} is not empty.`);
  }
  mkdirSync(folder, { recursive: true });
  return folder;
}

/** Copies the site out of the branch that GitHub Pages serves, as of the last fetch. */
function exportPublished(site) {
  const options = { cwd: REPOSITORY, maxBuffer: 2 ** 30 };
  const archive = spawnSync('git', ['archive', '--format=tar', PUBLISHED], options);
  if (archive.status !== 0) {
    console.log(`Found no ${PUBLISHED} branch, so the preview starts from an empty site.`);
    return;
  }
  const unpacked = spawnSync('tar', ['-x', '-C', site], { input: archive.stdout });
  if (unpacked.status !== 0) throw new SiteError(`Could not unpack the ${PUBLISHED} branch.`);
}

/**
 * Files the documentation at the root of the site under the version it belongs to.
 *
 * The site had one version before it had folders for versions, and that version sits at the
 * root. This moves it into its folder, once.
 *
 *   node scripts/docs-site/adopt.mjs --site site --version 0.1.1
 */
import { main, required } from './cli.mjs';
import { adopt } from './site.mjs';

const USAGE = `Usage: node scripts/docs-site/adopt.mjs --site <folder> --version <1.2.3>

  --site     the folder that holds the site, a checkout of the gh-pages branch
  --version  the release that the documentation at the root of the site describes`;

await main(USAGE, { site: { type: 'string' }, version: { type: 'string' } }, (values) => {
  const result = adopt({ site: required(values, 'site'), version: required(values, 'version') });
  console.log(
    `Moved ${result.pages} pages to ${result.path}/ and left a redirect for each of them. ` +
      `The latest release is ${result.latest}.`,
  );
});

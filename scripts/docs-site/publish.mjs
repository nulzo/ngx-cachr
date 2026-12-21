/**
 * Puts a build of the documentation on the site, as `next` or as a release.
 *
 *   node scripts/docs-site/publish.mjs --site site --build generated-docs --version 1.2.3
 */
import { main, required } from './cli.mjs';
import { LATEST, publish } from './site.mjs';

const USAGE = `Usage: node scripts/docs-site/publish.mjs --site <folder> --build <folder> --version <next | 1.2.3>

  --site     the folder that holds the site, a checkout of the gh-pages branch
  --build    the documentation to publish, as "npm run docs:build" leaves it in generated-docs
  --version  "next" for the main branch, or the version of a release`;

await main(
  USAGE,
  { site: { type: 'string' }, build: { type: 'string' }, version: { type: 'string' } },
  (values) => {
    const result = publish({
      site: required(values, 'site'),
      build: required(values, 'build'),
      version: required(values, 'version'),
    });
    console.log(
      result.isLatest
        ? `Published ${result.path}/, which is the latest release, and ${LATEST}/ with it.`
        : `Published ${result.path}/.`,
    );
    if (result.hasUnversionedRoot) {
      // GitHub Actions shows a line of this form as a warning on the run.
      console.log(
        '::warning::The root of the site still holds documentation without a version. ' +
          'File it under its version with scripts/docs-site/adopt.mjs, ' +
          'so that the root can lead to the latest release.',
      );
    }
  },
);

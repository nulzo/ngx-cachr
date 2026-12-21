# Contributing

## Checks

`npm run check` runs what CI runs on every pull request: the linter, the formatter, the tests of the library, of the examples and of the scripts, and the build. CI builds the documentation as well, with `npm run docs:build`.

## Releasing

`npm run release` runs the checks and publishes `dist/ngx-cachr` to npm, with the version from `projects/ngx-cachr/package.json`. Afterwards, tag the commit with that version and push the tag, which publishes the documentation of the release:

```bash
git tag v1.2.3
git push origin v1.2.3
```

## The documentation site

The site at https://nulzo.github.io/ngx-cachr/ keeps every version of the documentation in a folder of its own. A menu in the header of every page leads to the same page in the other versions.

| Folder    | Holds                                 | Updated by                  |
| --------- | ------------------------------------- | --------------------------- |
| `next/`   | the documentation of the main branch  | every push to `main`        |
| `v1.2/`   | the documentation of the 1.2 releases | a tag such as `v1.2.3`      |
| `latest/` | a copy of the newest release          | the tag of the newest minor |

A patch release replaces the folder of its minor version. A pre-release such as `v1.2.0-rc.1` gets no folder, because `next/` documents what is not released yet. The root of the site sends visitors to `latest/`, and `versions.json` beside the folders lists them for the menu.

Link to `latest/` where the newest release is meant, as the README does, and to a folder such as `v1.2/` where one version is meant.

### How it is published

The workflow in `.github/workflows/docs.yml` builds the documentation and commits it to the `gh-pages` branch, which GitHub Pages serves. The scripts it uses are in `scripts/docs-site`:

- `publish.mjs` puts a build into its folder and brings `versions.json`, `latest/` and the root up to date.
- `adopt.mjs` moves documentation that sits at the root of the site into the folder of its version.
- `deploy.sh` commits and pushes the result, and starts over when another deploy was faster.
- `version-menu.js` and `version-menu.css` are the menu. TypeDoc adds them to every page.

### Trying it out

```bash
npm run docs:build
```

```bash
npm run docs:preview -- --as 1.2.3
```

The preview takes the site that is published now, as of the last `git fetch`, and puts the build of your checkout on it: as `next`, and with `--as` as that release too. It serves the result at http://127.0.0.1:4173/ from a temporary folder. Nothing is uploaded.

### The documentation of 0.1

Version 0.1 was published at the root of the site, before the versions had folders. To move it to `v0.1/`, run the "Publish docs" workflow by hand once and enter `0.1.1`. Every old address keeps working, because a redirect stays where each page was. Until then the root keeps showing 0.1 and the workflow warns about it on every run.

To see the result first, add `--adopt 0.1.1` to the preview.

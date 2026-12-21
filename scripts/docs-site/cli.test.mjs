import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { HERE, page, run, useWorkspace } from './testing.mjs';

const workspace = useWorkspace();
const { write, build, read, list } = workspace;

function unversionedSite() {
  return write(workspace.site, { 'index.html': page('old start'), 'Api.html': page('old api') });
}

function versions() {
  return JSON.parse(read('versions.json')).versions.map(({ path }) => path);
}

describe('publish.mjs', () => {
  function publish(version, ...more) {
    return run('publish.mjs', '--site', workspace.site, '--build', build(version), ...more);
  }

  it('publishes the main branch', () => {
    const result = publish('next', '--version', 'next');

    assert.deepEqual(result, { status: 0, stdout: 'Published next/.\n', stderr: '' });
    assert.equal(read('next/index.html'), page('next'));
  });

  it('publishes a release, and says that it is the latest', () => {
    const result = publish('1.0.0', '--version', 'v1.0.0');

    assert.equal(result.status, 0);
    assert.equal(
      result.stdout,
      'Published v1.0/, which is the latest release, and latest/ with it.\n',
    );
    assert.equal(read('latest/index.html'), page('1.0.0'));
  });

  it('says nothing of latest/ for a patch of an older version', () => {
    publish('2.0.0', '--version', '2.0.0');
    assert.equal(publish('1.0.1', '--version', '1.0.1').stdout, 'Published v1.0/.\n');
  });

  it('warns while the root holds documentation without a version', () => {
    unversionedSite();
    const result = publish('next', '--version', 'next');

    assert.equal(result.status, 0);
    assert.match(result.stdout, /^Published next\/\.\n::warning::The root of the site still holds/);
    assert.match(result.stdout, /scripts\/docs-site\/adopt\.mjs/);
    assert.equal(read('index.html'), page('old start'));
  });

  it('has no warning for a site that has versions only', () => {
    assert.doesNotMatch(publish('next', '--version', 'next').stdout, /warning/);
  });

  for (const missing of ['site', 'build', 'version']) {
    it(`asks for --${missing}`, () => {
      const options = { site: workspace.site, build: build('next'), version: 'next' };
      delete options[missing];
      const result = run(
        'publish.mjs',
        ...Object.entries(options).flatMap(([k, v]) => [`--${k}`, v]),
      );

      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, new RegExp(`^Missing --${missing}\\.\\n\\nUsage: node scripts`));
      assert.equal(existsSync(workspace.site), false);
    });
  }

  it('explains an option it does not know', () => {
    const result = publish('next', '--verson', 'next');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unknown option '--verson'/);
    assert.match(result.stderr, /Usage: node scripts\/docs-site\/publish\.mjs/);
  });

  it('refuses a pre-release in one line, without a stack trace', () => {
    const result = publish('rc', '--version', 'v1.0.0-rc.1');

    assert.equal(result.status, 1);
    assert.match(result.stderr, /^"v1\.0\.0-rc\.1" is a pre-release\. Pre-releases have no folder/);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
    assert.equal(existsSync(workspace.site), false);
  });

  it('refuses a folder that holds no documentation', () => {
    const result = run(
      'publish.mjs',
      '--site',
      workspace.site,
      '--build',
      join(workspace.root, 'missing'),
      '--version',
      'next',
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /holds no documentation\. Run "npm run docs:build" first\./);
  });
});

describe('adopt.mjs', () => {
  it('moves the documentation at the root into its folder', () => {
    unversionedSite();
    const result = run('adopt.mjs', '--site', workspace.site, '--version', '0.1.1');

    assert.deepEqual(result, {
      status: 0,
      stdout:
        'Moved 2 pages to v0.1/ and left a redirect for each of them. ' +
        'The latest release is v0.1.\n',
      stderr: '',
    });
    assert.match(read('v0.1/Api.html'), /old api/);
    assert.match(read('Api.html'), /url=v0\.1\/Api\.html/);
  });

  it('refuses a site that has nothing at its root', () => {
    write(workspace.site, { '.nojekyll': '' });
    const result = run('adopt.mjs', '--site', workspace.site, '--version', '0.1.1');

    assert.equal(result.status, 1);
    assert.match(result.stderr, /has no unversioned site at its root, so nothing would move\./);
    assert.match(result.stderr, /Usage: node scripts\/docs-site\/adopt\.mjs/);
  });

  it('asks for --version', () => {
    unversionedSite();
    const result = run('adopt.mjs', '--site', workspace.site);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Missing --version\./);
    assert.equal(read('index.html'), page('old start'));
  });

  it('refuses to file the documentation under next', () => {
    unversionedSite();
    const result = run('adopt.mjs', '--site', workspace.site, '--version', 'next');

    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Only a release can take over the site at the root\./);
  });
});

describe('preview.mjs', () => {
  function preview(...more) {
    return run(
      'preview.mjs',
      '--from',
      workspace.site,
      '--build',
      build('this checkout'),
      '--out',
      join(workspace.root, 'out'),
      ...more,
    );
  }
  const out = (path) => read(join('..', 'out', path));

  it('puts the build on a copy of the site, as next', () => {
    write(workspace.site, { 'next/index.html': page('published'), 'next/Old.html': page('old') });
    const result = preview('--no-server');

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^Put the site together in .*out\n {2}next\/ {2}next\n$/);
    assert.equal(out('next/index.html'), page('this checkout'));
    assert.equal(read('next/index.html'), page('published'));
    assert.deepEqual(list('../out/next'), ['index.html']);
  });

  it('shows the site after a release with --as', () => {
    write(workspace.site, { '.nojekyll': '' });
    const result = preview('--no-server', '--as', '1.0.0');

    assert.match(result.stdout, /\n {2}next\/ {2}next\n {2}v1\.0\/ {2}1\.0 \(latest\)\n$/);
    assert.equal(out('latest/index.html'), page('this checkout'));
  });

  it('points at --adopt for a site without versions', () => {
    unversionedSite();
    const result = preview('--no-server');

    assert.match(result.stdout, /^The site has documentation without a version\. See it filed/);
    assert.equal(out('index.html'), page('old start'));
  });

  it('files that documentation under its version with --adopt', () => {
    unversionedSite();
    const result = preview('--no-server', '--adopt', '0.1.1', '--as', '1.0.0');

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /\n {2}next\/ {2}next\n {2}v1\.0\/ {2}1\.0 \(latest\)\n {2}v0\.1\/ {2}0\.1\n$/,
    );
    assert.match(out('v0.1/Api.html'), /old api/);
    assert.equal(read('index.html'), page('old start'));
  });

  it('ignores --adopt for a site that has versions already', () => {
    write(workspace.site, { '.nojekyll': '' });
    assert.equal(preview('--no-server', '--adopt', '0.1.1').status, 0);
  });

  it('refuses to write into a folder that is in use', () => {
    write(workspace.site, { '.nojekyll': '' });
    write(join(workspace.root, 'out'), { 'notes.txt': 'mine' });
    const result = preview('--no-server');

    assert.equal(result.status, 1);
    assert.match(result.stderr, /out is not empty\./);
    assert.equal(out('notes.txt'), 'mine');
  });

  it('refuses a release it cannot file', () => {
    write(workspace.site, { '.nojekyll': '' });
    const result = preview('--no-server', '--as', '1.0.0-rc.1');

    assert.equal(result.status, 1);
    assert.match(result.stderr, /is a pre-release/);
    assert.match(result.stderr, /Usage: npm run docs:preview/);
  });

  it('serves the site', async () => {
    write(workspace.site, { '.nojekyll': '' });
    const server = spawn(process.execPath, [
      join(HERE, 'preview.mjs'),
      ...['--from', workspace.site, '--build', build('this checkout')],
      ...['--out', join(workspace.root, 'out'), '--port', '0'],
    ]);
    try {
      const url = await new Promise((found, failed) => {
        let output = '';
        server.stdout.on('data', (chunk) => {
          output += chunk;
          const match = /Serving it at (\S+)/.exec(output);
          if (match) found(match[1]);
        });
        server.on('exit', () => failed(new Error(`The preview stopped: ${output}`)));
      });

      assert.equal(await (await fetch(new URL('next/', url))).text(), page('this checkout'));
      assert.match(await (await fetch(url)).text(), /url=next\//);
    } finally {
      server.kill();
    }
  });
});

describe('deploy.sh', { skip: process.platform === 'win32' }, () => {
  function git(folder, ...args) {
    const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid'];
    const result = spawnSync('git', [...identity, ...args], { cwd: folder, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }

  /** Stands in for GitHub: a repository with a gh-pages branch, and a checkout of it as the site. */
  function publishedSite(files = { '.nojekyll': '' }) {
    const remote = join(workspace.root, 'remote.git');
    git(workspace.root, 'init', '--quiet', '--bare', '--initial-branch=gh-pages', remote);
    const seed = write(join(workspace.root, 'seed'), files);
    git(seed, 'init', '--quiet', '--initial-branch=gh-pages');
    git(seed, 'add', '--all');
    git(seed, 'commit', '--quiet', '--message', 'seed');
    git(seed, 'push', '--quiet', remote, 'gh-pages');
    git(workspace.root, 'clone', '--quiet', remote, workspace.site);
    return remote;
  }

  function deploy(message, ...command) {
    const { status, stdout, stderr } = spawnSync(
      'bash',
      [join(HERE, 'deploy.sh'), workspace.site, message, ...command],
      { encoding: 'utf8' },
    );
    return { status, stdout, stderr };
  }

  function publishing(version) {
    const args = ['--site', workspace.site, '--build', build(version), '--version', version];
    return [process.execPath, join(HERE, 'publish.mjs'), ...args];
  }

  /** A file of the site as GitHub has it. */
  const published = (remote, path) => git(remote, 'show', `gh-pages:${path}`);
  const commits = (remote) => git(remote, 'log', '--format=%s', 'gh-pages').split('\n');

  it('commits what the command changed, and pushes it', () => {
    const remote = publishedSite();
    const result = deploy('deploy: next from abc123', ...publishing('next'));

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Published next\/\.\nPushed the site\.\n$/);
    assert.equal(published(remote, 'next/index.html'), page('next'));
    assert.deepEqual(commits(remote), ['deploy: next from abc123', 'seed']);
    assert.equal(
      git(remote, 'log', '-1', '--format=%an <%ae>', 'gh-pages'),
      'github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>',
    );
  });

  it('pushes nothing when nothing changed', () => {
    const remote = publishedSite();
    deploy('first', ...publishing('next'));
    const result = deploy('second', ...publishing('next'));

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /The site is up to date already\.\n$/);
    assert.deepEqual(commits(remote), ['first', 'seed']);
  });

  it('starts from the site as it is published, whatever the checkout holds', () => {
    const remote = publishedSite();
    const other = join(workspace.root, 'other');
    git(workspace.root, 'clone', '--quiet', remote, other);
    write(other, { 'v0.1/index.html': page('0.1') });
    git(other, 'add', '--all');
    git(other, 'commit', '--quiet', '--message', 'elsewhere');
    git(other, 'push', '--quiet', 'origin', 'gh-pages');
    write(workspace.site, { 'leftover.txt': 'from an earlier step', '.nojekyll': 'changed' });

    const result = deploy('deploy: next', ...publishing('next'));

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(commits(remote), ['deploy: next', 'elsewhere', 'seed']);
    assert.equal(published(remote, 'v0.1/index.html'), page('0.1'));
    assert.equal(published(remote, '.nojekyll'), '');
    assert.equal(git(remote, 'ls-tree', '--name-only', 'gh-pages', 'leftover.txt'), '');
  });

  it('starts over when another deploy got there first, and keeps the work of both', () => {
    const remote = publishedSite();
    const other = join(workspace.root, 'other');
    git(workspace.root, 'clone', '--quiet', remote, other);
    // The command publishes next, and the first time it runs, a release lands meanwhile.
    const racing = join(workspace.root, 'racing.sh');
    const [node, tool, ...args] = publishing('next');
    const release = ['--site', other, '--build', build('1.0.0'), '--version', '1.0.0'];
    writeFileSync(
      racing,
      `set -e
"${node}" "${tool}" ${args.map((arg) => `"${arg}"`).join(' ')}
if [ ! -e "${workspace.root}/raced" ]; then
  touch "${workspace.root}/raced"
  "${node}" "${tool}" ${release.map((arg) => `"${arg}"`).join(' ')} > /dev/null
  git -C "${other}" add --all
  git -C "${other}" -c user.name=Test -c user.email=test@example.invalid commit --quiet --message release
  git -C "${other}" push --quiet origin gh-pages
fi
`,
    );

    const result = deploy('deploy: next', 'bash', racing);

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /The site changed in the meantime\. Starting over \(attempt 1 of 5\)\./,
    );
    assert.match(result.stdout, /Pushed the site\.\n$/);
    assert.deepEqual(commits(remote), ['deploy: next', 'release', 'seed']);
    assert.deepEqual(JSON.parse(published(remote, 'versions.json')), {
      latest: 'v1.0',
      versions: [
        { name: 'next', path: 'next' },
        { name: '1.0', path: 'v1.0' },
      ],
    });
    assert.equal(published(remote, 'next/index.html'), page('next'));
    assert.equal(published(remote, 'latest/index.html'), page('1.0.0'));
    assert.match(published(remote, 'index.html'), /url=latest\//);
  });

  it('gives up after five attempts', () => {
    const remote = publishedSite();
    const hook = join(remote, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\nexit 1\n');
    chmodSync(hook, 0o755);

    const result = deploy('deploy: next', ...publishing('next'));

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Could not push the site\.\n$/);
    assert.equal(result.stdout.match(/Starting over/g).length, 5);
    assert.match(result.stdout, /attempt 5 of 5/);
    assert.deepEqual(commits(remote), ['seed']);
  });

  it('stops when the command fails, and pushes nothing', () => {
    const remote = publishedSite();
    const result = deploy('deploy: rc', ...publishing('1.0.0-rc.1'));

    assert.equal(result.status, 1);
    assert.match(result.stderr, /is a pre-release/);
    assert.deepEqual(commits(remote), ['seed']);
  });

  it('moves the documentation at the root into its folder', () => {
    const remote = publishedSite({ 'index.html': page('old start'), 'Api.html': page('old api') });
    const result = deploy(
      'deploy: move the documentation at the root to 0.1.1',
      process.execPath,
      join(HERE, 'adopt.mjs'),
      ...['--site', workspace.site, '--version', '0.1.1'],
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(published(remote, 'v0.1/Api.html'), /old api/);
    assert.match(published(remote, 'Api.html'), /url=v0\.1\/Api\.html/);
    assert.match(published(remote, 'index.html'), /url=latest\//);
    assert.deepEqual(versions(), ['v0.1']);
  });
});

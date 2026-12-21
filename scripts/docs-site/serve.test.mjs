import assert from 'node:assert/strict';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { serve } from './serve.mjs';
import { page, useWorkspace } from './testing.mjs';

const workspace = useWorkspace();
let server;

beforeEach(async () => {
  workspace.write(workspace.site, {
    'index.html': page('root'),
    'v1.0/index.html': page('1.0'),
    'v1.0/assets/main.js': 'main()',
    'v1.0/assets/style.css': 'body {}',
    'v1.0/assets/icons.svg': '<svg/>',
    'v1.0/assets/search.bin': 'data',
    'v1.0/my page.html': page('mine'),
    'versions.json': '{}',
    'empty/.keep': '',
  });
  workspace.write(workspace.root, { 'outside.txt': 'secret' });
  server = await serve(workspace.site, 0);
});

afterEach(() => server.close());

/** Asks the server for a path, without following redirects. */
function get(path, options) {
  return fetch(new URL(path, server.url), { redirect: 'manual', ...options });
}

/** Asks for a path exactly as written, which `fetch` would tidy up first. */
function raw(path) {
  return new Promise((done, failed) => {
    request(new URL(server.url), { path }, (response) => {
      response.resume();
      response.on('end', () => done(response.statusCode));
    })
      .on('error', failed)
      .end();
  });
}

describe('serve', () => {
  it('listens on this machine alone, on a port of its own', () => {
    assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  });

  it('answers with the start page of a folder', async () => {
    assert.equal(await (await get('/')).text(), page('root'));
    assert.equal(await (await get('/v1.0/')).text(), page('1.0'));
  });

  it('answers with a file', async () => {
    const response = await get('/v1.0/assets/main.js');
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'main()');
  });

  for (const [path, type] of [
    ['/v1.0/', 'text/html; charset=utf-8'],
    ['/v1.0/assets/main.js', 'text/javascript; charset=utf-8'],
    ['/v1.0/assets/style.css', 'text/css; charset=utf-8'],
    ['/v1.0/assets/icons.svg', 'image/svg+xml'],
    ['/versions.json', 'application/json; charset=utf-8'],
    ['/v1.0/assets/search.bin', 'application/octet-stream'],
  ]) {
    it(`tells the browser what ${path} is`, async () => {
      assert.equal((await get(path)).headers.get('content-type'), type);
    });
  }

  it('lets the browser keep nothing, so that a change shows at once', async () => {
    assert.equal((await get('/versions.json')).headers.get('cache-control'), 'no-store');
  });

  it('finds a file whose name is written as an address', async () => {
    assert.equal(await (await get('/v1.0/my%20page.html')).text(), page('mine'));
  });

  it('ignores what follows the question mark', async () => {
    assert.equal(await (await get('/v1.0/?theme=dark')).text(), page('1.0'));
  });

  it('sends a folder without a slash at its end to the one with it', async () => {
    const response = await get('/v1.0');
    assert.equal(response.status, 301);
    assert.equal(response.headers.get('location'), '/v1.0/');
  });

  it('keeps the question mark and what follows it on that way', async () => {
    assert.equal((await get('/v1.0?theme=dark')).headers.get('location'), '/v1.0/?theme=dark');
  });

  it('answers a request for the headers alone', async () => {
    const response = await get('/v1.0/assets/main.js', { method: 'HEAD' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(await response.text(), '');
  });

  for (const path of ['/missing.html', '/v1.0/missing/', '/v2.0/index.html', '/empty/']) {
    it(`has nothing at ${path}`, async () => {
      const response = await get(path);
      assert.equal(response.status, 404);
      assert.equal(await response.text(), 'Not found\n');
    });
  }

  it('has nothing at a missing page for a request for the headers alone', async () => {
    assert.equal((await get('/missing.html', { method: 'HEAD' })).status, 404);
  });

  for (const path of ['/..%2Foutside.txt', '/v1.0/..%2F..%2Foutside.txt', '/../outside.txt']) {
    it(`keeps to its folder, asked for ${path}`, async () => {
      assert.equal(await raw(path), 404);
    });
  }

  it('has nothing at an address it cannot read', async () => {
    assert.equal(await raw('/%E0%A4%A'), 404);
  });

  it('reports a port that is taken', async () => {
    const port = Number(new URL(server.url).port);
    await assert.rejects(serve(workspace.site, port), { code: 'EADDRINUSE' });
  });

  it('stops when it is closed', async () => {
    const other = await serve(join(workspace.site, 'v1.0'), 0);
    assert.equal((await fetch(other.url)).status, 200);
    await other.close();
    await assert.rejects(fetch(other.url));
  });
});

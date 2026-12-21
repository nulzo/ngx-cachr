/** Helpers for the tests of the documentation site. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));

/** A page with a head, as a documentation tool would write it. */
export function page(text) {
  return `<html><head><title>${text}</title></head><body>${text}</body></html>`;
}

/**
 * Gives every test a temporary folder of its own, and removes it afterwards.
 *
 * @returns {{ root: string, site: string, write: Function, build: Function, read: Function, list: Function }}
 */
export function useWorkspace() {
  const workspace = {
    root: '',
    /** Where the tests keep the site. It does not exist until something is written to it. */
    site: '',
    /** Writes files, given as an object of paths and contents, into a folder. */
    write(folder, files) {
      for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(folder, path)), { recursive: true });
        writeFileSync(join(folder, path), content);
      }
      return folder;
    },
    /** Writes a build of the documentation, whose start page shows its name. */
    build(name, files = {}) {
      return workspace.write(join(workspace.root, name), { 'index.html': page(name), ...files });
    },
    /** Reads a file of the site. */
    read(path) {
      return readFileSync(join(workspace.site, path), 'utf8');
    },
    /** The names in a folder of the site, in order. */
    list(path = '.') {
      return readdirSync(join(workspace.site, path)).sort();
    },
  };
  beforeEach(() => {
    workspace.root = mkdtempSync(join(tmpdir(), 'docs-site-test-'));
    workspace.site = join(workspace.root, 'site');
  });
  afterEach(() => {
    rmSync(workspace.root, { recursive: true, force: true });
  });
  return workspace;
}

/** Runs one of the command line tools, and returns how it ended and what it printed. */
export function run(tool, ...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(HERE, tool), ...args], {
    encoding: 'utf8',
  });
  return { status, stdout, stderr };
}

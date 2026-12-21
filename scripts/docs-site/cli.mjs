/** What the command line tools of the documentation site have in common. */
import { parseArgs } from 'node:util';
import { SiteError } from './site.mjs';

/**
 * Runs a command line tool: reads its options, and reports a mistake in them in one line.
 *
 * @param {string} usage How to call the tool, shown when the options are wrong.
 * @param {import('node:util').ParseArgsConfig['options']} options
 * @param {(values: Record<string, string | boolean | undefined>) => unknown} run
 */
export async function main(usage, options, run) {
  try {
    const { values } = parseArgs({ options });
    await run(values);
  } catch (error) {
    if (!(error instanceof SiteError) && !error?.code?.startsWith('ERR_PARSE_ARGS')) throw error;
    console.error(`${error.message}\n\n${usage}`);
    process.exitCode = 1;
  }
}

/** Reads an option that the tool cannot work without. */
export function required(values, name) {
  const value = values[name];
  if (typeof value === 'string' && value !== '') return value;
  throw new SiteError(`Missing --${name}.`);
}

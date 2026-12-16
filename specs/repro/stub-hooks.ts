// Redirects third-party imports to the stand-ins in ./stubs (node_modules is not
// installed and the task forbids installing packages). Only library boundaries are
// stubbed; every repo module under test is imported and executed unchanged.
// Import this file FIRST, then dynamically import the repo modules.
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

// package.json has no "type": "module", so tsx compiles these files as CJS and
// import.meta is unavailable; tests are run from the repo root.
const ROOT = process.cwd();
const stub = (file: string) => pathToFileURL(path.join(ROOT, 'specs', 'repro', 'stubs', file)).href;

const STUBS: Record<string, string> = {
  'fast-xml-parser': stub('fast-xml-parser.mjs'),
  'next/server': stub('next-server.mjs'),
  clsx: stub('clsx.mjs'),
  'tailwind-merge': stub('clsx.mjs'),
  'drizzle-orm': stub('drizzle-orm.mjs'),
  'drizzle-orm/pg-core': stub('drizzle-pg-core.mjs'),
  'drizzle-orm/vercel-postgres': stub('drizzle-vercel-postgres.mjs'),
  '@vercel/postgres': stub('drizzle-vercel-postgres.mjs'),
  react: stub('react.mjs'),
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = STUBS[specifier];
    if (url) return { url, format: 'module', shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

/** Root of the repo, for dynamic imports of the real modules. */
export const repo = (rel: string) => pathToFileURL(path.join(ROOT, rel)).href;

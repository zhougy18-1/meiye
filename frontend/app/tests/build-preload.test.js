import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));

test('lazy preload URLs resolve to emitted files from the actual /js/ importer', () => {
  let checked = 0;
  const failures = [];
  for (const name of readdirSync(path.join(dist, 'js'))) {
    if (!name.endsWith('.js')) continue;
    const source = readFileSync(path.join(dist, 'js', name), 'utf8');
    for (const map of source.matchAll(/\w+\.f=\[([^\]]+)\]/g)) {
      for (const dependency of JSON.parse(`[${map[1]}]`)) {
        checked++;
        const url = new URL(dependency, `http://127.0.0.1/js/${name}`);
        if (!dependency.startsWith('/') || !existsSync(path.join(dist, url.pathname))) {
          failures.push(`${name}: ${dependency} -> ${url.pathname}`);
        }
      }
    }
  }
  assert.ok(checked > 0, 'must exercise real lazy-loading dependency maps');
  assert.deepEqual(failures, [], 'preload must never request /js/css or /js/js assets');
});

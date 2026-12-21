import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('.dockerignore', () => {
  it('keeps secrets out of the build context (Dockerfile does COPY . .)', async () => {
    const lines = (await fs.readFile(path.join(root, '.dockerignore'), 'utf8'))
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    for (const pattern of ['.env', '.env.*', '.aws', '*.pem', 'credentials']) {
      assert.ok(lines.includes(pattern), `.dockerignore must list ${pattern}`);
    }
    // The example file stays in the context, and the negation must come after `.env.*`.
    assert.ok(lines.indexOf('!.env.example') > lines.indexOf('.env.*'));
  });
});

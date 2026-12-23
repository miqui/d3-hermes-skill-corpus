import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** `**` + `/` spans zero or more directories; `*` and `?` stay within one path segment. */
function patternToRegExp(pattern) {
  const source = pattern
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map((part) => {
      if (part === '**/') return '(?:.*/)?';
      if (part === '**') return '.*';
      if (part === '*') return '[^/]*';
      if (part === '?') return '[^/]';
      return part.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${source}$`);
}

/**
 * Subset of Docker's matching rules, enough for this repo's .dockerignore: patterns are
 * anchored at the context root, matching a directory excludes its contents, last match wins.
 */
function createIgnoreMatcher(text) {
  const rules = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const negated = line.startsWith('!');
      const pattern = (negated ? line.slice(1) : line).replace(/^\/|\/$/g, '');
      return { negated, regExp: patternToRegExp(pattern) };
    });
  return (file) => {
    const segments = file.split('/');
    const candidates = segments.map((_, index) => segments.slice(0, index + 1).join('/'));
    let ignored = false;
    for (const { negated, regExp } of rules) {
      if (candidates.some((candidate) => regExp.test(candidate))) ignored = !negated;
    }
    return ignored;
  };
}

const SECRET_FILES = [
  '.env',
  '.env.local',
  '.aws/credentials',
  '.aws/config',
  'server.pem',
  'server.key',
  'credentials',
  'credentials.json',
];

describe('.dockerignore', () => {
  it('keeps secrets out of the build context at any depth (Dockerfile does COPY . .)', async () => {
    const isIgnored = createIgnoreMatcher(await fs.readFile(path.join(root, '.dockerignore'), 'utf8'));
    for (const file of SECRET_FILES) {
      for (const candidate of [file, `app/${file}`, `deploy/prod/${file}`]) {
        assert.equal(isIgnored(candidate), true, `${candidate} must be excluded`);
      }
    }
  });

  it('keeps the files the image needs', async () => {
    const isIgnored = createIgnoreMatcher(await fs.readFile(path.join(root, '.dockerignore'), 'utf8'));
    for (const file of ['.env.example', 'package.json', 'server.mjs', 'server/corpus-route.mjs', 'src/App.tsx']) {
      assert.equal(isIgnored(file), false, `${file} must stay in the context`);
    }
  });

  it('the matcher detects root-only patterns and later negations', () => {
    assert.equal(createIgnoreMatcher('*.pem')('certs/server.pem'), false);
    assert.equal(createIgnoreMatcher('**/*.pem\n!*.pem')('server.pem'), false);
    assert.equal(createIgnoreMatcher('**/*.pem\n!*.pem')('certs/server.pem'), true);
    assert.equal(createIgnoreMatcher('!.env.example\n**/.env.*')('.env.example'), true);
  });
});

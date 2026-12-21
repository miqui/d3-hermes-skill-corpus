import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Minimal valid corpus object. */
export function makeCorpus(skillCount = 3, overrides = {}) {
  const skills = Array.from({ length: skillCount }, (_, index) => ({
    id: `cat/skill-${index}`,
    slug: `skill-${index}`,
    name: `skill-${index}`,
    path: `cat/skill-${index}`,
    categoryPath: ['cat'],
    tags: [],
    relatedSkills: [],
  }));
  return {
    generatedAt: '2026-12-21T15:00:00.000Z',
    sourceRoot: '/fake/skills',
    stats: { skillCount, nodeCount: skillCount + 1, maxDepth: 2 },
    skills,
    tree: { id: 'root', name: 'skills', type: 'root', path: '.', children: [] },
    ...overrides,
  };
}

export const corpusText = (corpus = makeCorpus()) => JSON.stringify(corpus, null, 2);

export async function makeTempDir(prefix = 'corpus-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

/** Stand-in for the SDK's streaming GetObject body. */
export function sdkBody(buffer) {
  return { transformToByteArray: async () => new Uint8Array(buffer) };
}

/** Collects stdout/stderr lines. */
export function makeIo() {
  const out = [];
  const err = [];
  return {
    out,
    err,
    stdout: (line) => out.push(String(line)),
    stderr: (line) => err.push(String(line)),
  };
}

export function awsError(name, message = name, status) {
  return Object.assign(new Error(message), { name, $metadata: status ? { httpStatusCode: status } : undefined });
}

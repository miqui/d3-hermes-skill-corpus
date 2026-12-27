import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { readProfileSkills } from '../scripts/lib/profile-skills.mjs';
import { ALL_PROFILES, createMarkers, FAIR_CHANCE, markerPath, STATUSES, usableProfileSkills } from '../src/lib/skillStatus.mjs';

const tried = { othersUsedSince: FAIR_CHANCE };
const untried = { othersUsedSince: FAIR_CHANCE - 1 };
const snapshot = {
  profiles: [
    { id: 'dev', installed: 100, skills: { a: { uses: 1, lastUsed: '2026-06-30' }, b: tried, c: { disabled: true, uses: 9 }, d: { disabled: true } } },
    { id: 'sre', installed: 100, skills: { a: untried, b: untried, c: untried, e: { othersUsedSince: 0 } } },
  ],
};

test('status: an installed skill only counts as unused after a fair chance', () => {
  const markers = createMarkers(snapshot, ALL_PROFILES);
  const inProfile = (id) => ['a', 'b', 'c', 'e', 'toString'].map((skill) => markers.status(skill, id));
  assert.deepEqual(inProfile('dev'), ['used', 'unused', 'disabled', 'absent', 'absent']);
  assert.deepEqual(inProfile('sre'), ['untried', 'untried', 'untried', 'untried', 'absent']);
  assert.equal(markers.describe('e', 'sre'), 'Installed in sre, too early to judge: no other skills used since');
});

test('status: a small profile can give a fair chance too', () => {
  const statusAfter = (othersUsedSince, installed) =>
    createMarkers({ profiles: [{ id: 'qa', installed, skills: { a: { othersUsedSince } } }] }, 'qa').status('a');
  assert.deepEqual([3, 4].map((others) => statusAfter(others, 8)), ['untried', 'unused']);
  assert.deepEqual([0, 1].map((others) => statusAfter(others, 3)), ['untried', 'unused']);
});

test('status: over all profiles, the strongest evidence wins', () => {
  const markers = createMarkers(snapshot, ALL_PROFILES);
  assert.deepEqual(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => markers.status(id)), [
    'used', 'unused', 'untried', 'disabled', 'untried', 'absent',
  ]);
  assert.deepEqual(markers.count(['a', 'b', 'f']), { used: 1, unused: 1, untried: 0, disabled: 0, absent: 1 });
  assert.equal(markers.summarize(['a', 'b', 'f']), '1 used, 1 never used, 1 not installed');
  assert.equal(markers.describe('c'), 'Installed, too early to judge in sre. Disabled in dev');
  assert.equal(markers.describe('f'), 'Not installed in any profile');
  assert.equal(markers.describe('a', 'dev'), 'Used once in dev, last on 2026-06-30');
});

test('status: with one profile chosen, the others are not marked', () => {
  const markers = createMarkers(snapshot, 'dev');
  assert.equal(markers.status('e'), 'absent');
  assert.equal(markers.status('a', 'sre'), 'absent');
  assert.equal(markers.describe('a', 'sre'), '');
  assert.equal(markers.summarize(['a'], 'sre'), '');
});

test('markerPath: every status looks different, and a missing skill has no marker', () => {
  assert.equal(markerPath('absent'), '');
  assert.equal(new Set(STATUSES.map(markerPath)).size, STATUSES.length - 1); // used and unused differ by fill
});

test('usableProfileSkills: one invalid entry rejects the snapshot', () => {
  const valid = { profiles: [{ id: 'dev', skills: {} }] };
  assert.equal(usableProfileSkills(valid), valid);
  for (const entry of [null, {}, { id: 'x' }, { id: '', skills: {} }, { id: 'x', skills: [] }, { id: 'x', skills: { a: null } }]) {
    assert.equal(usableProfileSkills({ profiles: [...valid.profiles, entry] }), null);
  }
  for (const value of [null, {}, { profiles: [] }]) assert.equal(usableProfileSkills(value), null);
});

async function hermesHome(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'hermes-skills-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const write = async (file, text) => {
    await fs.mkdir(path.dirname(path.join(home, file)), { recursive: true });
    await fs.writeFile(path.join(home, file), text);
  };
  const skill = (file, name) => write(`${file}/SKILL.md`, name ? `---\nname: ${name}\n---\nBody` : 'Body');
  return { home, skill, write };
}

test('readProfileSkills: follows the Hermes rules for installed and disabled skills', async (t) => {
  const { home, skill, write } = await hermesHome(t);
  await skill('skills/devops/argo', 'argo-workflows'); // same path as in the corpus
  await skill('skills/moved/kube', 'kubernetes'); // same name, another folder
  await skill('skills/devops/argo/references/inner', 'inner'); // part of argo
  await skill('skills/.archive/old', 'old');
  await skill('skills/private-thing', 'private-thing');
  await skill('skills/hermes-agent');
  await skill('shared/extra', 'extra');
  await fs.symlink(path.join(home, 'skills'), path.join(home, 'skills/loop'));
  await write('config.yaml', `skills:\n  disabled: [kubernetes, hermes-agent]\n  external_dirs: [${path.join(home, 'shared')}]\n`);
  await write('skills/.usage.json', JSON.stringify({ kubernetes: { use_count: 2, last_used_at: '2026-06-30T10:00:00.1Z' } }));

  const corpus = [
    ['devops/argo', 'argo-workflows'], ['devops/kubernetes', 'kubernetes'], ['x/inner', 'inner'], ['x/old', 'old'],
    ['hermes-agent', 'hermes-agent'], ['x/extra', 'extra'], ['copy/argo', 'argo-workflows'],
  ].map(([id, name]) => ({ id, name }));
  const [profile] = await readProfileSkills(home, ['default'], corpus);

  assert.deepEqual(profile, {
    id: 'default',
    history: 'recorded',
    totalUses: 2,
    lastUsed: '2026-06-30',
    installed: 5,
    outsideCorpus: 1,
    skills: {
      'devops/argo': { othersUsedSince: 0 },
      'devops/kubernetes': { disabled: true, uses: 2, lastUsed: '2026-06-30' },
      'hermes-agent': { othersUsedSince: 0 },
      'x/extra': { othersUsedSince: 0 },
    },
  });
});

test('readProfileSkills: history copied with a cloned profile is not counted, its own later use is', async (t) => {
  const { home, skill, write } = await hermesHome(t);
  const corpus = [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }];
  const used = (count, last) => ({ use_count: count, last_used_at: last });
  const original = { a: used(5, '2026-06-01T00:00:00.123456Z'), b: used(3, '2026-06-02T00:00:00.654321Z') };
  const usage = { dev: original, clone: original, later: { ...original, b: used(4, '2026-07-01T00:00:00.1Z') }, fresh: null };
  for (const [id, records] of Object.entries(usage)) {
    await skill(`profiles/${id}/skills/a`, 'a');
    await skill(`profiles/${id}/skills/b`, 'b');
    if (records) await write(`profiles/${id}/skills/.usage.json`, JSON.stringify(records));
    await new Promise((resolve) => setTimeout(resolve, 15)); // so that the folders differ in age
  }

  const [clone, dev, fresh, later] = await readProfileSkills(home, ['clone', 'dev', 'fresh', 'later'], corpus);
  assert.deepEqual([dev.history, dev.totalUses], ['recorded', 8]);
  assert.deepEqual([clone.history, clone.totalUses, clone.skills], ['copied', 0, { a: { othersUsedSince: 0 }, b: { othersUsedSince: 0 } }]);
  assert.deepEqual([fresh.history, fresh.totalUses, fresh.skills], ['none', 0, { a: { othersUsedSince: 0 }, b: { othersUsedSince: 0 } }]);

  await write('profiles/dev/skills/.usage.json', JSON.stringify({ a: used(5, '2999-01-01T00:00:00.1Z') }));
  const [active] = await readProfileSkills(home, ['dev'], corpus);
  assert.deepEqual(active.skills.b, { othersUsedSince: 1 }); // here before that use
  assert.deepEqual([later.history, later.skills], ['recorded', { a: { othersUsedSince: 0 }, b: { uses: 4, lastUsed: '2026-07-01' } }]);
});

test('profiles:snapshot: writes both files, leaves the corpus alone and keeps private skill names out', async (t) => {
  const { home, skill, write } = await hermesHome(t);
  await write('profile.yaml', 'description: Coordinator\n');
  await skill('skills/a', 'a');
  await skill('skills/secret-project', 'secret-project');
  const corpusText = JSON.stringify({ skills: [{ id: 'a', name: 'a' }] });
  await write('corpus.json', corpusText);
  const file = (name) => path.join(home, name);
  const { stdout } = await promisify(execFile)(process.execPath, [
    'scripts/snapshot-profile-roles.mjs', '--hermes-home', home, '--corpus', file('corpus.json'),
    '--output', file('roles.json'), '--skills-output', file('skills.json'),
  ]);
  assert.match(stdout, /default: 1 corpus skills installed.*1 more not in the corpus/);
  assert.equal(await fs.readFile(file('corpus.json'), 'utf8'), corpusText);
  assert.ok(usableProfileSkills(JSON.parse(await fs.readFile(file('skills.json'), 'utf8'))));
  for (const name of ['roles.json', 'skills.json']) assert.doesNotMatch(await fs.readFile(file(name), 'utf8'), /secret/);
});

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

const usageRecord = (use_count, last_used_at, created_at) => ({ use_count, last_used_at, created_at });
/** Profiles are created in this order. `clone` starts with a copy of the skills and history of `dev`. */
async function clonedProfiles(t) {
  const { home, skill, write } = await hermesHome(t);
  const save = (id, records) => write(`profiles/${id}/skills/.usage.json`, JSON.stringify(records));
  const start = { a: usageRecord(57, '2026-06-01T00:00:00.123456Z', '2026-01-01'), b: usageRecord(3, '2026-06-02T00:00:00.654321Z', '2026-01-02') };
  for (const id of ['dev', 'clone', 'fresh']) {
    await skill(`profiles/${id}/skills/a`, 'a');
    await skill(`profiles/${id}/skills/b`, 'b');
    if (id !== 'fresh') await save(id, start);
    await new Promise((resolve) => setTimeout(resolve, 15)); // so that the folders differ in age
  }
  const corpus = [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }];
  const read = async (previous) =>
    Object.fromEntries((await readProfileSkills(home, ['clone', 'dev', 'fresh'], corpus, previous)).map((profile) => [profile.id, profile]));
  return { home, read, save, start };
}
const LATER = '2999-01-01T00:00:00.1Z';
const uses = ({ history, totalUses, skills }) => [history, totalUses, skills.a.uses ?? 0, skills.b.uses ?? 0];

test('readProfileSkills: history copied with a cloned profile is not counted', async (t) => {
  const { read } = await clonedProfiles(t);
  const { clone, dev, fresh } = await read();
  assert.deepEqual(uses(dev), ['recorded', 60, 57, 3]);
  assert.deepEqual(uses(clone), ['copied', 0, 0, 0]);
  assert.deepEqual(clone.skills, { a: { othersUsedSince: 0, copied: 57 }, b: { othersUsedSince: 0, copied: 3 } });
  assert.deepEqual([...uses(fresh), fresh.skills], ['none', 0, 0, 0, { a: { othersUsedSince: 0 }, b: { othersUsedSince: 0 } }]);
});

test('readProfileSkills: a clone gets no uses when the original profile uses the skill again', async (t) => {
  const { read, save, start } = await clonedProfiles(t);
  await save('dev', { ...start, a: usageRecord(58, LATER, '2026-01-01') });
  const { clone, dev } = await read();
  assert.deepEqual(uses(dev), ['recorded', 61, 58, 3]);
  assert.deepEqual(uses(clone), ['copied', 0, 0, 0]);
  assert.deepEqual(dev.skills.b, { uses: 3, lastUsed: '2026-06-02' });
});

test('readProfileSkills: a clone only gets the uses it made itself', async (t) => {
  const { read, save, start } = await clonedProfiles(t);
  const before = Object.values(await read());
  await save('clone', { ...start, a: usageRecord(59, LATER, '2026-01-01') });
  const { clone } = await read();
  assert.deepEqual(uses(clone), ['recorded', 2, 2, 0]);
  assert.deepEqual(clone.skills.b, { othersUsedSince: 1, copied: 3 });

  // Once both have moved on, only an earlier snapshot knows where the clone started. Without one: the provable minimum.
  await save('dev', { ...start, a: usageRecord(70, LATER, '2026-01-01') });
  assert.deepEqual(uses((await read(before)).clone), ['recorded', 2, 2, 0]);
  assert.deepEqual(uses((await read()).clone), ['recorded', 1, 1, 0]);
  await save('dev', { ...start, a: usageRecord(58, LATER, '2026-01-01') });
  assert.deepEqual(uses((await read()).clone), ['recorded', 2, 2, 0]);
  // Hermes may give a record a new creation date. The earlier snapshot still tells.
  await save('clone', { ...start, a: usageRecord(59, LATER, '2026-12-01') });
  assert.deepEqual(uses((await read(before)).clone), ['recorded', 2, 2, 0]);
});

test('readProfileSkills: two profiles that use the same skill on their own both count', async (t) => {
  const { read, save } = await clonedProfiles(t);
  await save('fresh', { a: usageRecord(4, LATER, '2026-08-01') });
  const { dev, fresh } = await read();
  assert.deepEqual([uses(dev), uses(fresh)], [['recorded', 60, 57, 3], ['recorded', 4, 4, 0]]);
  // Its history can be older than its folder, for example after moving to a new computer.
  await save('fresh', { a: usageRecord(4, '2026-05-12T00:00:00Z', '2026-05-01') });
  assert.deepEqual(uses((await read()).fresh), ['recorded', 4, 4, 0]);
});

test('profiles:snapshot: the next snapshot remembers how many uses a clone started with', async (t) => {
  const { home, save, start } = await clonedProfiles(t);
  for (const id of ['dev', 'clone']) await fs.writeFile(path.join(home, 'profiles', id, 'profile.yaml'), 'description: Developer\n');
  const file = (name) => path.join(home, name);
  await fs.writeFile(file('corpus.json'), JSON.stringify({ skills: [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }] }));
  const snapshot = async () => {
    const options = ['--hermes-home', home, '--corpus', file('corpus.json'), '--output', file('roles.json'), '--skills-output', file('skills.json')];
    await promisify(execFile)(process.execPath, ['scripts/snapshot-profile-roles.mjs', ...options]);
    return JSON.parse(await fs.readFile(file('skills.json'), 'utf8')).profiles.find(({ id }) => id === 'clone').skills.a;
  };
  assert.equal((await snapshot()).copied, 57);
  await save('dev', { ...start, a: usageRecord(90, LATER, '2026-01-01') });
  await save('clone', { ...start, a: usageRecord(61, LATER, '2026-01-01') });
  assert.deepEqual(await snapshot(), { uses: 4, lastUsed: '2999-01-01', copied: 57 });
  assert.deepEqual(await snapshot(), { uses: 4, lastUsed: '2999-01-01', copied: 57 }); // and passes it on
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

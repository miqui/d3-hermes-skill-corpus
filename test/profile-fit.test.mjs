import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readProfileRoles } from '../scripts/lib/profile-roles.mjs';
import { fitBand, inScopeText, scoreProfileFit, usableProfileRoles } from '../src/lib/profileFit.mjs';

const skill = (id, overrides = {}) => ({
  id,
  name: id.split('/').at(-1),
  categoryPath: id.split('/').slice(0, -1),
  tags: [],
  description: '',
  ...overrides,
});

test('inScopeText: drops work the role leaves to others, even across line breaks', () => {
  const text = inScopeText(
    'Own planning; send software\n  debugging to dev unless retained. Reports defects without owning deployment. ' +
      'Do not take on writing tasks. Verify with tests; and hand back changed files.',
  );
  assert.match(text, /planning/);
  assert.match(text, /Reports defects/);
  assert.match(text, /tests/);
  assert.doesNotMatch(text, /debugging|deployment|writing|files/);
});

test('scoreProfileFit: each profile gets the skill its role describes', () => {
  const skills = [
    skill('ops/kubernetes', { tags: ['deployments'] }),
    skill('dev/playwright', { description: 'regression coverage for user journeys' }),
    skill('home/lights'),
  ];
  const fit = scoreProfileFit(skills, [
    { id: 'sre', description: 'Kubernetes deployment operations.' },
    { id: 'qa', description: 'Turns defects into regression coverage.' },
  ]);

  const [sre, qa] = fit.get('ops/kubernetes');
  assert.ok(sre.score > 0.5 && sre.score <= 1);
  assert.deepEqual(new Set(sre.words), new Set(['kubernetes', 'deployment']));
  assert.equal(qa.score, 0);
  assert.ok(fit.get('dev/playwright')[1].score > fit.get('dev/playwright')[0].score);
  assert.deepEqual(fit.get('home/lights').map((entry) => entry.band), ['none', 'none']);
});

test('scoreProfileFit: filler words never match, useful two-letter words do', () => {
  const skills = [skill('a/or-to-the', { description: 'or to the' }), skill('b/ci')];
  const fit = scoreProfileFit(skills, [{ id: 'dev', description: 'Go to the CI or not' }]);
  assert.equal(fit.get('a/or-to-the')[0].score, 0);
  assert.deepEqual(fit.get('b/ci')[0].words, ['ci']);
});

test('scoreProfileFit: identical roles score the same, and missing fields are tolerated', () => {
  const role = 'Python testing';
  const fit = scoreProfileFit([{ id: 'python', name: 'python' }], [
    { id: 'dev', description: role },
    { id: 'dev2', description: role },
    { id: 'empty', description: '' },
  ]);
  const [dev, dev2, empty] = fit.get('python');
  assert.deepEqual(dev, dev2);
  assert.equal(empty.score, 0);
  assert.equal(scoreProfileFit([], []).size, 0);
});

test('usableProfileRoles: one invalid entry rejects the snapshot', () => {
  const dev = { id: 'dev', description: 'Python' };
  const valid = { generatedAt: '2026-01-01T00:00:00Z', profiles: [dev] };
  assert.equal(usableProfileRoles(valid), valid);

  const badEntries = [null, 'dev', {}, { id: 'dev' }, { description: 'x' }, { id: '', description: 'x' }, { id: 1, description: 'x' }];
  for (const entry of badEntries) assert.equal(usableProfileRoles({ profiles: [dev, entry] }), null);
  for (const value of [null, [], {}, { profiles: [] }, { profiles: 'dev' }]) assert.equal(usableProfileRoles(value), null);
});

test('fitBand: thresholds are inclusive', () => {
  assert.deepEqual([0, 0.1, 0.25, 0.4, 1].map(fitBand), ['none', 'weak', 'medium', 'strong', 'strong']);
});

test('readProfileRoles: default first, only the description, skips profiles without one', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'hermes-roles-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  assert.deepEqual(await readProfileRoles(home), []);

  const write = async (dir, text) => {
    await fs.mkdir(path.join(home, dir), { recursive: true });
    await fs.writeFile(path.join(home, dir, 'profile.yaml'), text);
  };
  await write('.', 'description: Coordinator\ntoken: private\n');
  await write('profiles/sre', 'description: Runs\n  production\n');
  await write('profiles/blank', 'description_auto: false\n');
  await fs.mkdir(path.join(home, 'profiles/empty'));
  await fs.writeFile(path.join(home, 'profiles/.DS_Store'), '');

  assert.deepEqual(await readProfileRoles(home), [
    { id: 'default', description: 'Coordinator' },
    { id: 'sre', description: 'Runs production' },
  ]);

  await write('profiles/sre', 'description: [broken');
  await assert.rejects(readProfileRoles(home), /Could not parse .*sre/);
});

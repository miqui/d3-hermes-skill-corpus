import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FAIR_CHANCE } from '../src/lib/skillStatus.mjs';
import { folderText, listRows, profileNote, tallyTree } from '../src/lib/treeTable.mjs';

const skill = (id) => ({ id: `skill:${id}`, name: id, type: 'skill', skillId: id });
const folder = (id, ...children) => ({ id, name: id, type: 'group', children });
const tree = folder('root', skill('zeta'), folder('ops', skill('argo'), skill('helm'), folder('deep', skill('trace'))), folder('code', skill('python'), skill('go')));
const profile = (id, skills, more = {}) => ({ id, history: 'recorded', installed: 100, totalUses: 9, lastUsed: '2026-06-30', skills, ...more });
const tried = { othersUsedSince: FAIR_CHANCE };
const untried = { othersUsedSince: 0 };
const dev = profile('dev', {
  python: { uses: 5, lastUsed: '2026-05-01' }, go: tried, trace: { uses: 7, lastUsed: '2026-04-01' }, argo: { disabled: true, uses: 2, lastUsed: '2026-06-01' },
});
const sre = profile('sre', { python: untried, argo: untried, helm: untried }, { history: 'copied', totalUses: 0, lastUsed: '' });
const everything = new Set(['root', 'ops', 'deep', 'code']);
const names = (options, top = tallyTree(tree, [dev, sre])) =>
  listRows(top, { expandedIds: everything, show: null, sort: 'name', ...options }).map((row) => row.node.name);

test('tallyTree: folders add up everything below them, per profile and together', () => {
  const top = tallyTree(tree, [dev, sre]);
  assert.deepEqual([top.skills, top.uses, top.lastUsed], [6, 14, '2026-06-01']);
  assert.deepEqual(top.cells[0], { status: null, installed: 4, used: 2, unused: 1, uses: 14, lastUsed: '2026-06-01' });
  assert.deepEqual(top.cells[1], { status: null, installed: 3, used: 0, unused: 0, uses: 0, lastUsed: '' });
  assert.deepEqual(top.counts, { used: 2, unused: 1, untried: 2, disabled: 0, absent: 1 }); // argo is untried in sre
  const ops = top.children.find(({ node }) => node.name === 'ops');
  assert.deepEqual([ops.skills, ops.uses, ops.cells[0].installed], [3, 9, 2]);
});

test('tallyTree: works without profiles and for an empty tree', () => {
  assert.deepEqual([tallyTree(tree, []).skills, tallyTree(tree, []).cells], [6, []]);
  assert.equal(tallyTree(folder('root'), [dev]).cells[0].installed, 0);
});

test('listRows: opens only expanded folders, folders first', () => {
  assert.deepEqual(names(), ['code', 'go', 'python', 'ops', 'deep', 'trace', 'argo', 'helm', 'zeta']);
  assert.deepEqual(names({ expandedIds: new Set(['root', 'deep']) }), ['code', 'ops', 'zeta']); // `deep` is in a closed folder
});

test('listRows: sorts inside each folder', () => {
  assert.deepEqual(names({ sort: 'uses' }), ['ops', 'deep', 'trace', 'argo', 'helm', 'code', 'python', 'go', 'zeta']);
  assert.deepEqual(names({ sort: 'lastUsed' }), ['ops', 'argo', 'deep', 'trace', 'helm', 'code', 'python', 'go', 'zeta']);
  // Without any use, a profile's column sorts by what it has installed.
  assert.deepEqual(names({ sort: 1 }), ['ops', 'argo', 'helm', 'deep', 'trace', 'code', 'python', 'go', 'zeta']);
});

test('listRows: a filter keeps the matching skills, their folders and the folder totals', () => {
  assert.deepEqual(names({ show: 'used' }), ['code', 'python', 'ops', 'deep', 'trace']);
  assert.deepEqual(names({ show: 'absent' }), ['zeta']);
  assert.deepEqual(names({ show: 'disabled' }), []);
  const [code] = listRows(tallyTree(tree, [dev, sre]), { expandedIds: new Set(), show: 'used', sort: 'name' });
  assert.deepEqual([code.listed, code.skills, folderText(code.cells[0])], [1, 2, '1 of 2']);
});

test('folderText: no verdict before anything can be judged', () => {
  assert.equal(folderText({ installed: 0, used: 0, unused: 0 }), '');
  assert.equal(folderText({ installed: 42, used: 0, unused: 0 }), '42 installed');
  assert.equal(folderText({ installed: 42, used: 0, unused: 1 }), '0 of 42');
  assert.equal(folderText({ installed: 42, used: 26, unused: 0 }), '26 of 42');
});

test('profileNote: says whether a column can show use at all', () => {
  const top = tallyTree(tree, [dev, sre]);
  assert.equal(profileNote(dev, top.cells[0]), 'last used 2026-06-01');
  assert.equal(profileNote(dev, { ...top.cells[0], lastUsed: '' }), 'used, date unknown');
  assert.equal(profileNote(dev, { ...top.cells[0], uses: 0 }), 'no use of these skills');
  assert.equal(profileNote(sre, top.cells[1]), 'cloned, no use yet');
  assert.equal(profileNote({ ...sre, history: 'none' }, top.cells[1]), 'no use yet');
});

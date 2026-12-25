import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRelatedLinks, findOverlaps } from '../src/lib/skillRelations.mjs';

const words = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix}${index}`).join(' ');

const skill = (id, overrides = {}) => ({
  id,
  name: id.split('/').at(-1),
  tags: [],
  description: '',
  bodyMarkdown: '',
  relatedSkillIds: [],
  ...overrides,
});

test('findOverlaps: copied body with different metadata is reported as shared text', () => {
  const body = words('step', 60);
  const [overlap, ...rest] = findOverlaps([
    skill('a/billing', { bodyMarkdown: body }),
    skill('b/costs', { bodyMarkdown: `${body} plus one extra line` }),
    skill('c/other', { bodyMarkdown: words('unrelated', 60) }),
  ]);
  assert.equal(rest.length, 0);
  assert.deepEqual([overlap.source, overlap.target, overlap.reason], ['a/billing', 'b/costs', 'text']);
  assert.ok(overlap.bodyScore > 0.9 && overlap.bodyScore < 1);
  assert.equal(overlap.metadataScore, 0);
});

test('findOverlaps: same purpose with different bodies is reported as similar metadata', () => {
  const overlaps = findOverlaps([
    skill('web/github-pages-jekyll', { tags: ['jekyll'], bodyMarkdown: words('one', 40) }),
    skill('dev/jekyll-github-pages', { tags: ['jekyll'], bodyMarkdown: words('two', 40) }),
    skill('ops/kubernetes', { tags: ['cluster'], bodyMarkdown: words('three', 40) }),
  ]);
  assert.equal(overlaps.length, 1);
  assert.equal(overlaps[0].reason, 'metadata');
  assert.equal(overlaps[0].bodyScore, 0);
});

test('findOverlaps: a skill inside another skill folder is reported as nested', () => {
  const shared = { name: 'rust', description: 'idiomatic rust guide' };
  const overlaps = findOverlaps([skill('dev/rust', shared), skill('dev/rust/references/upstream', shared)]);
  assert.equal(overlaps[0].reason, 'nested');

  // A shared name prefix is not nesting.
  const siblings = findOverlaps([skill('dev/rust', shared), skill('dev/rust-two', shared)]);
  assert.equal(siblings[0].reason, 'metadata');
});

test('findOverlaps: sorts by score, honours the threshold, tolerates missing fields', () => {
  const body = words('step', 60);
  const skills = [
    skill('a', { bodyMarkdown: body }),
    skill('b', { bodyMarkdown: body }),
    skill('c', { bodyMarkdown: words('step', 40) }),
    { id: 'd', name: 'd' },
  ];
  const overlaps = findOverlaps(skills);
  assert.deepEqual(overlaps.map((entry) => entry.score), overlaps.map((entry) => entry.score).sort((x, y) => y - x));
  assert.equal(overlaps[0].score, 1);
  assert.equal(findOverlaps(skills, 0.99).length, 1);
  assert.deepEqual(findOverlaps([]), []);
});

test('buildRelatedLinks: merges both directions and drops self, unresolved and unknown ids', () => {
  const links = buildRelatedLinks([
    skill('a', { relatedSkillIds: ['b', null, 'a', 'missing'] }),
    skill('b', { relatedSkillIds: ['a', 'c'] }),
    skill('c', { relatedSkillIds: undefined }),
    skill('d', { relatedSkillIds: 42 }),
  ]);
  assert.deepEqual(links, [
    { source: 'a', target: 'b' },
    { source: 'b', target: 'c' },
  ]);
});

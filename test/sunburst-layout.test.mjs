import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hierarchy, partition } from 'd3';
import {
  arcShown,
  fitText,
  focusArc,
  LINE_HEIGHT,
  maxZoom,
  placeName,
  resolvePath,
  ringEdges,
  visibleReach,
} from '../src/lib/sunburstLayout.mjs';

const OUTER = 340;
const WHOLE = { x0: -350, x1: 350, y0: -350, y1: 350 };
const measure = (text) => text.length * 6;
const skill = (id) => ({ id, type: 'skill' });
const folder = (id, ...children) => ({ id, type: 'group', children });
const skills = (count, prefix = 'some-skill-name') => Array.from({ length: count }, (_, i) => skill(`${prefix}-${i}`));
const layout = (tree) => {
  const root = hierarchy(tree).sum((d) => (d.type === 'skill' ? 1 : 0));
  return partition().size([2 * Math.PI, root.height + 1])(root);
};
const open = (root, id) => {
  const focus = root.find((node) => node.data.id === id);
  const edges = ringEdges(focus.height, OUTER);
  return focus
    .descendants()
    .slice(1)
    .map((node) => ({ node, arc: focusArc(node, focus, edges) }));
};

test('ringEdges: grows from the centre to exactly the rim, for any depth', () => {
  for (let height = 0; height <= 8; height += 1) {
    const edges = ringEdges(height, OUTER);
    edges.slice(1).forEach((edge, index) => assert.ok(edge > edges[index]));
    assert.ok(edges[0] > 0);
    assert.ok(Math.abs(edges.at(-1) - OUTER) < 1e-9 && edges.at(-1) <= OUTER);
  }
});

test('focusArc: an opened folder fills the circle, and one deep corner does not squeeze the rest', () => {
  const root = layout(folder('root', folder('mixed', ...skills(76), folder('a', folder('b', skill('deep')))), folder('other', ...skills(9, 'x'))));
  const arcs = open(root, 'mixed');
  const direct = arcs.filter(({ node }) => node.depth === 2);
  const turn = direct.reduce((sum, { arc }) => sum + arc.x1 - arc.x0, 0);
  assert.ok(Math.abs(turn - 2 * Math.PI) < 1e-9);
  arcs
    .filter(({ node }) => node.data.type === 'skill')
    .forEach(({ arc }) => assert.ok(Math.abs(arc.r1 - OUTER) < 1e-9));
  const shallow = direct.find(({ node }) => node.data.type === 'skill').arc;
  assert.ok(shallow.r1 - shallow.r0 > OUTER * 0.7);
});

test('focusArc: everything outside the opened folder, and the folder itself, is hidden', () => {
  const root = layout(folder('root', folder('mine', ...skills(3)), folder('other', folder('nested', ...skills(9, 'x')))));
  const focus = root.find((node) => node.data.id === 'mine');
  const shown = root.descendants().filter((node) => arcShown(focusArc(node, focus, ringEdges(focus.height, OUTER))));
  assert.deepEqual(shown.map((node) => node.parent.data.id), ['mine', 'mine', 'mine']);
});

test('focusArc: levels beyond the last ring stay hidden until opened', () => {
  const root = layout(folder('root', folder('1', folder('2', folder('3', folder('4', skill('5')))))));
  const shown = open(root, 'root').filter(({ arc }) => arcShown(arc));
  assert.deepEqual(shown.map(({ node }) => node.data.id), ['1', '2', '3', '4']);
  assert.ok(Math.abs(shown.at(-1).arc.r1 - OUTER) < 1e-9);
});

test('fitText: whole, cut to the room, or nothing', () => {
  assert.equal(fitText('abcdefghij', 60, measure), 'abcdefghij');
  assert.equal(fitText('abcdefghij', 54, measure), 'abcdefgh…');
  assert.equal(fitText('abcdefghij', 30, measure), null);
  assert.equal(fitText('abc', 10, measure), null);
});

test('placeName: names never touch each other or leave their arc, from 1 to 1000 skills', () => {
  for (const count of [1, 2, 5, 20, 76, 130, 300, 600, 1000]) {
    const root = layout(folder('root', ...skills(count)));
    for (const k of [1, 2, maxZoom(count, OUTER)]) {
      open(root, 'root').forEach(({ arc, node }) => {
        const name = placeName(arc, node.data.id, { k, isSkill: true, measure, view: WHOLE });
        if (!name) return;
        const length = measure(name.text) / k;
        const angle = arc.x1 - arc.x0;
        if (name.along) {
          assert.ok(length <= angle * name.r);
          return;
        }
        assert.ok(name.r - length / 2 >= arc.r0 && name.r + length / 2 <= arc.r1);
        assert.ok(angle * (name.r - length / 2) * k >= LINE_HEIGHT - 1e-6, `${count} skills at zoom ${k}`);
      });
    }
  }
});

test('placeName: every name shows for up to 130 skills, and for more once zoomed in', () => {
  const named = (count, k) =>
    open(layout(folder('root', ...skills(count))), 'root').filter(({ arc, node }) =>
      placeName(arc, node.data.id, { k, isSkill: true, measure, view: WHOLE }),
    ).length;
  for (const count of [1, 2, 5, 20, 76, 130]) assert.equal(named(count, 1), count);
  assert.equal(named(300, 1), 0);
  for (const count of [300, 600, 1000]) assert.equal(named(count, maxZoom(count, OUTER)), count);
});

test('placeName: turns a name the other way rather than cutting it', () => {
  const place = (arc, name) => placeName(arc, name, { k: 1, isSkill: false, measure, view: WHOLE });
  const wide = { x0: 0, x1: 0.6, r0: 100, r1: 340 };
  assert.equal(place(wide, 'short').along, true);
  assert.deepEqual([place(wide, 'n'.repeat(30)).along, place(wide, 'n'.repeat(30)).text.length], [false, 30]);
  const flat = { x0: 0, x1: 1, r0: 80, r1: 110 };
  assert.deepEqual([place(flat, 'n'.repeat(12)).along, place(flat, 'n'.repeat(12)).text.length], [true, 12]);
});

test('visibleReach: where a line from the centre crosses the visible box', () => {
  const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-9);
  const right = visibleReach(Math.PI / 2, { x0: 50, x1: 120, y0: -10, y1: 10 });
  near(right.near, 50);
  near(right.far, 120);
  near(visibleReach(0, WHOLE).far, 350);
  near(visibleReach(0, WHOLE).near, 0);
  assert.equal(visibleReach(-Math.PI / 2, { x0: 50, x1: 120, y0: -10, y1: 10 }), null);
  assert.equal(visibleReach(0, { x0: 50, x1: 120, y0: -10, y1: 10 }), null);
});

test('placeName: zoomed in, each name stays in the part of its arc that is on screen', () => {
  const k = maxZoom(600, OUTER);
  const half = 350 / k;
  const view = { x0: 200 - half, x1: 200 + half, y0: -half, y1: half };
  // Lines that reach the right-hand edge have all of the view to use.
  const across = open(layout(folder('root', ...skills(600))), 'root').filter(
    ({ arc }) => Math.abs(Math.tan((arc.x0 + arc.x1) / 2 - Math.PI / 2)) * view.x1 < half * 0.9 && arc.x1 < Math.PI,
  );
  assert.ok(across.length > 10);
  across.forEach(({ arc, node }) => {
    const name = placeName(arc, node.data.id, { k, isSkill: true, measure, view });
    assert.ok(name, node.data.id);
    const length = measure(name.text) / k / 2;
    const thick = LINE_HEIGHT / k / 2;
    for (const r of [name.r - length, name.r + length]) {
      for (const side of [-thick, thick]) {
        const x = Math.sin(name.angle) * r + Math.cos(name.angle) * side;
        const y = -Math.cos(name.angle) * r + Math.sin(name.angle) * side;
        assert.ok(x >= view.x0 && x <= view.x1 && y >= view.y0 && y <= view.y1);
      }
    }
  });
});

test('resolvePath: goes as far as the folders still exist', () => {
  const root = hierarchy(folder('root', folder('a', folder('b', skill('s')))));
  const ids = (path) => resolvePath(root, path).map((node) => node.data.id);
  assert.deepEqual(ids(['root', 'a', 'b']), ['root', 'a', 'b']);
  assert.deepEqual(ids(['root', 'a', 'gone', 'b']), ['root', 'a']);
  assert.deepEqual(ids(['root', 'a', 'b', 's']), ['root', 'a', 'b']);
  assert.deepEqual(ids([]), ['root']);
});

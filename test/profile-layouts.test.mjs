import assert from 'node:assert/strict';
import { test } from 'node:test';
import { goodFits, hubPositions, layoutConstellation, placeLabels, swarmOffsets } from '../src/lib/profileLayouts.mjs';

const fits = (...scores) => scores.map((score) => ({ score }));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

test('goodFits: medium or better, best first, threshold inclusive', () => {
  assert.deepEqual(goodFits(fits(0.25, 0.24, 0.5, 0)), [2, 0]);
  assert.deepEqual(goodFits(fits(0.1)), []);
});

test('hubPositions: inside the canvas and apart, for any number of profiles', () => {
  for (let count = 1; count <= 9; count += 1) {
    const hubs = hubPositions(count, 1000, 600);
    assert.equal(hubs.length, count);
    hubs.forEach((hub, index) => {
      assert.ok(hub.x > 0 && hub.x < 1000 && hub.y > 0 && hub.y < 600);
      hubs.slice(index + 1).forEach((other) => assert.ok(distance(hub, other) > 100));
    });
  }
});

test('layoutConstellation: skills settle by their hub, shared ones in between, unmatched ones are left out', () => {
  const fitBySkillId = new Map([
    ['left', fits(0.5, 0)],
    ['right', fits(0.1, 0.3)],
    ['both', fits(0.4, 0.4)],
    ['neither', fits(0.2, 0.2)],
  ]);
  const skills = [...fitBySkillId.keys(), 'unscored'].map((id) => ({ id }));
  const layout = () => layoutConstellation(skills, fitBySkillId, 2, 1000, 600, 30);
  const { hubs, nodes } = layout();
  const dot = (id) => nodes.find((node) => node.id === id);

  assert.deepEqual(nodes.map((node) => node.id), ['left', 'right', 'both']);
  assert.ok(distance(dot('left'), hubs[0]) < distance(dot('left'), hubs[1]) / 2);
  assert.ok(distance(dot('right'), hubs[1]) < distance(dot('right'), hubs[0]) / 2);
  assert.ok(Math.abs(distance(dot('both'), hubs[0]) - distance(dot('both'), hubs[1])) < 60);
  assert.ok(distance(dot('left'), hubs[0]) < distance(dot('right'), hubs[1]), 'a stronger fit sits closer');
  assert.deepEqual(layout(), { hubs, nodes });
});

test('swarmOffsets: dots never overlap, unless the lane is too low for them', () => {
  const xs = Array.from({ length: 60 }, (_, index) => (index * 7) % 50);
  const offsets = swarmOffsets(xs, 5, Infinity);
  xs.forEach((x, a) => {
    for (let b = a + 1; b < xs.length; b += 1) {
      assert.ok(Math.hypot(x - xs[b], offsets[a] - offsets[b]) >= 10 - 1e-3);
    }
  });
  assert.ok(Math.max(...swarmOffsets(xs, 5, 20).map(Math.abs)) <= 20 + 1e-9);
  assert.deepEqual(swarmOffsets([], 5, 20), []);
  assert.deepEqual(swarmOffsets([0, 100], 5, 20), [0, 0]);
});

test('placeLabels: earlier dots win, and names stay in bounds and off dots and each other', () => {
  const bounds = { x0: 0, x1: 200, y0: 0, y1: 100 };
  const dots = [
    { id: 'a', x: 190, y: 50, r: 5, labelWidth: 60 },
    { id: 'b', x: 150, y: 50, r: 5, labelWidth: 60 },
    { id: 'unnamed', x: 20, y: 50, r: 5, labelWidth: 0 },
    { id: 'too-wide', x: 100, y: 90, r: 5, labelWidth: 500 },
  ];
  const labels = placeLabels(dots, { bounds, limit: 9, height: 14 });
  assert.deepEqual([...labels.keys()], ['a', 'b']);
  assert.deepEqual([...placeLabels(dots, { bounds, limit: 1, height: 14 }).keys()], ['a']);

  const names = [...labels.values()].map(({ x, y }) => ({ x0: x, x1: x + 60, y0: y, y1: y + 14 }));
  const marks = dots.map(({ x, y, r }) => ({ x0: x - r, x1: x + r, y0: y - r, y1: y + r }));
  names.forEach((name, index) => {
    assert.ok(name.x0 >= 0 && name.x1 <= 200 && name.y0 >= 0 && name.y1 <= 100);
    [...marks, ...names.slice(index + 1)].forEach((other) => {
      const apart = name.x1 <= other.x0 || other.x1 <= name.x0 || name.y1 <= other.y0 || other.y1 <= name.y0;
      assert.ok(apart);
    });
  });
  assert.equal(placeLabels(dots, { bounds, limit: 0, height: 14 }).size, 0);
  assert.equal(placeLabels(dots, { bounds, limit: 9, height: 14, obstacles: [bounds] }).size, 0);
});

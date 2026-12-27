// Geometry for the profile constellation and fit lanes views. No DOM, so `node --test` can import it directly.
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3';

export const LINK_MINIMUM = 0.25; // a medium fit, see fitBand

const TICKS = 300;
const HUB_SPACE = 175; // from a hub to the border
const EDGE = 14; // keeps dots off the border

/** Indexes of the profiles a skill is a medium or strong fit for, best first. */
export function goodFits(fits) {
  return fits
    .map((fit, index) => ({ index, score: fit.score }))
    .filter(({ score }) => score >= LINK_MINIMUM)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ index }) => index);
}

/** Dot radius for a skill's best score: area grows with the score. */
export const dotRadius = (score) => 3 + 7 * Math.sqrt(Math.min(1, Math.max(0, score - LINK_MINIMUM) / 0.4));

/**
 * Spreads the hubs evenly on an ellipse, starting top left: two sit side by side, four in the corners. Stretched
 * to use the whole canvas, less the room each hub needs for its own skills.
 */
export function hubPositions(count, width, height) {
  const angles = Array.from({ length: count }, (_, index) => ((2 * index - 1) / count - 0.5) * Math.PI);
  const spread = (values, size) => {
    const reach = Math.max(...values.map(Math.abs));
    const room = size / 2 - Math.min(HUB_SPACE, size * 0.27);
    return values.map((value) => size / 2 + (count > 1 && reach > 1e-6 ? (value / reach) * room : 0));
  };
  const xs = spread(angles.map(Math.cos), width);
  const ys = spread(angles.map(Math.sin), height);
  return xs.map((x, index) => ({ x, y: ys[index] }));
}

/**
 * Places every skill with at least one good fit. A skill for one profile settles around its hub, closer when the
 * fit is stronger; a shared skill settles between its hubs, nearer the better fit. The same input always gives
 * the same picture.
 */
export function layoutConstellation(skills, fitBySkillId, profileCount, width, height, hubRadius) {
  const hubs = hubPositions(profileCount, width, height);
  const nodes = skills.flatMap((skill, index) => {
    const fits = fitBySkillId.get(skill.id) ?? [];
    const profiles = goodFits(fits);
    if (profiles.length === 0) return [];
    const total = profiles.reduce((sum, profile) => sum + fits[profile].score, 0);
    const centre = (axis) => profiles.reduce((sum, profile) => sum + hubs[profile][axis] * fits[profile].score, 0) / total;
    const target = { x: centre('x'), y: centre('y') };
    const angle = index * 2.4; // golden angle, so starting points never coincide
    const score = fits[profiles[0]].score;
    return [
      {
        id: skill.id,
        profiles,
        score,
        r: dotRadius(score),
        target,
        x: target.x + 40 * Math.cos(angle),
        y: target.y + 40 * Math.sin(angle),
      },
    ];
  });

  const shared = (node) => node.profiles.length > 1;
  const fixedHubs = hubs.map((hub) => ({ ...hub, fx: hub.x, fy: hub.y, r: hubRadius, profiles: [], target: hub }));
  const links = nodes.filter((node) => !shared(node)).map((node) => ({ source: fixedHubs[node.profiles[0]], target: node }));
  const simulation = forceSimulation([...fixedHubs, ...nodes])
    .force('collide', forceCollide((node) => node.r + 3).iterations(3))
    .force('charge', forceManyBody().strength((node) => (node.profiles.length > 0 ? -14 : 0)).distanceMax(120))
    .force('hub', forceLink(links).distance(({ target }) => hubRadius + 24 + 130 * (0.6 - Math.min(0.6, target.score))).strength(0.5))
    .force('x', forceX((node) => node.target.x).strength((node) => (shared(node) ? 0.2 : 0)))
    .force('y', forceY((node) => node.target.y).strength((node) => (shared(node) ? 0.2 : 0)))
    .stop();
  for (let tick = 0; tick < TICKS; tick += 1) {
    simulation.tick();
    nodes.forEach((node) => {
      node.x = Math.min(width - EDGE, Math.max(EDGE, node.x));
      node.y = Math.min(height - EDGE, Math.max(EDGE, node.y));
    });
  }
  return { hubs, nodes: nodes.map(({ id, profiles, r, score, x, y }) => ({ id, profiles, r, score, x, y })) };
}

/**
 * Beeswarm: for each x, how far to move a dot off the lane's centre line so that no two dots overlap.
 * Squeezes the swarm when it would be taller than the lane.
 */
export function swarmOffsets(xs, radius, maxOffset) {
  const size = radius * 2;
  const placed = [];
  const offsets = new Array(xs.length).fill(0);
  const order = xs.map((_, index) => index).sort((a, b) => xs[b] - xs[a] || a - b);
  for (const index of order) {
    const near = placed.filter((other) => Math.abs(xs[other] - xs[index]) < size);
    const candidates = [0];
    near.forEach((other) => {
      const rise = Math.sqrt(size ** 2 - (xs[other] - xs[index]) ** 2);
      candidates.push(offsets[other] - rise, offsets[other] + rise);
    });
    candidates.sort((a, b) => Math.abs(a) - Math.abs(b));
    offsets[index] = candidates.find((y) =>
      near.every((other) => Math.hypot(xs[other] - xs[index], offsets[other] - y) >= size - 1e-6),
    );
    placed.push(index);
  }
  const tallest = Math.max(0, ...offsets.map(Math.abs));
  return tallest > maxOffset ? offsets.map((y) => (y * maxOffset) / tallest) : offsets;
}

const boxesTouch = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/**
 * Chooses which dots get a name. Goes through `dots` in order (most important first) and keeps a name only where
 * it fits inside `bounds` without covering a dot or another name. Returns id -> top-left corner of the text.
 */
export function placeLabels(dots, { bounds, limit, height, obstacles = [] }) {
  const taken = [...obstacles];
  const labels = new Map();
  const dotBoxes = dots.map(({ x, y, r }) => ({ x0: x - r, x1: x + r, y0: y - r, y1: y + r }));
  for (const dot of dots) {
    if (labels.size >= limit) break;
    if (!dot.labelWidth) continue;
    const { labelWidth: width, r, x, y } = dot;
    const corners = [
      { x: x + r + 4, y: y - height / 2 },
      { x: x - r - 4 - width, y: y - height / 2 },
      // Above or below: centred, then starting or ending at the dot.
      ...[x - width / 2, x - r, x + r - width].flatMap((left) => [
        { x: left, y: y - r - 3 - height },
        { x: left, y: y + r + 3 },
      ]),
    ];
    const corner = corners.find((from) => {
      const box = { x0: from.x, x1: from.x + width, y0: from.y, y1: from.y + height };
      const inside = box.x0 >= bounds.x0 && box.x1 <= bounds.x1 && box.y0 >= bounds.y0 && box.y1 <= bounds.y1;
      return inside && ![...taken, ...dotBoxes].some((other) => boxesTouch(box, other));
    });
    if (!corner) continue;
    labels.set(dot.id, corner);
    taken.push({ x0: corner.x, x1: corner.x + width, y0: corner.y, y1: corner.y + height });
  }
  return labels;
}

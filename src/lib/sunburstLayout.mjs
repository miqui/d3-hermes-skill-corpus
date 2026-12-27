// Geometry for the zoomable sunburst: how wide each ring is, where an arc goes once a folder is
// opened, and which names fit. Lengths are in chart units; `k` is the zoom, so length * k is pixels.

export const MAX_LEVELS = 4; // rings shown at once; deeper levels appear as you open folders
export const LINE_HEIGHT = 13; // px a name needs across
export const MARKER_ROOM = 18; // px kept free for its marker at the outer end of a skill

// Share of the ring space per level. The outer one is widest because skill names go there.
const RING_SHARES = { 1: [1], 2: [0.35, 0.65], 3: [0.3, 0.22, 0.48], 4: [0.3, 0.2, 0.16, 0.34] };
const CENTER_SHARE = 0.24;
const EDGE = 4; // px between a name and the end of its arc
const ALONG_MINIMUM = 110; // px of arc from which a name follows the curve instead of pointing outwards
const SHORTEST_CUT = 6; // characters; a name cut shorter than this says nothing
const FULL_TURN = 2 * Math.PI;

/** Ring boundaries from the centre circle to the rim, for a folder `height` levels deep. */
export function ringEdges(height, outer) {
  const shares = RING_SHARES[Math.max(1, Math.min(height, MAX_LEVELS))];
  const center = outer * CENTER_SHARE;
  let used = 0;
  return [center, ...shares.map((share) => center + (outer - center) * (used += share))].map((edge) =>
    Math.min(edge, outer),
  );
}

/**
 * Where a node goes when `focus` is open. Skills, and folders on the last ring, run to the rim, so a
 * folder with one deep corner does not squeeze all its other skills into a thin ring.
 */
export function focusArc(node, focus, edges) {
  const turn = (angle) => Math.max(0, Math.min(1, (angle - focus.x0) / (focus.x1 - focus.x0))) * FULL_TURN;
  const level = node.depth - focus.depth;
  const last = edges.length - 1;
  const inner = edges[Math.max(0, Math.min(last, level - 1))];
  const toRim = !node.children || level >= last;
  return { x0: turn(node.x0), x1: turn(node.x1), r0: inner, r1: level < 1 ? inner : toRim ? edges[last] : edges[level] };
}

export const arcShown = (arc) => arc.x1 - arc.x0 > 1e-6 && arc.r1 - arc.r0 > 1e-6;

/** The middle of an arc. A full ring has no middle, so its name goes at the top. */
export const arcMiddle = (arc) => (arc.x1 - arc.x0 > FULL_TURN - 1e-6 ? 0 : (arc.x0 + arc.x1) / 2);

/** The name, cut to fit `room` pixels, or null when too little of it would be left. */
export function fitText(text, room, measure) {
  if (measure(text) <= room) return text;
  let low = 0;
  let high = text.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(`${text.slice(0, middle)}…`) <= room) low = middle;
    else high = middle - 1;
  }
  return low >= SHORTEST_CUT ? `${text.slice(0, low)}…` : null;
}

/** How far from the centre the line at `angle` enters and leaves the visible box, or null when it misses it. */
export function visibleReach(angle, view) {
  let near = 0;
  let far = Infinity;
  for (const [step, low, high] of [
    [Math.sin(angle), view.x0, view.x1],
    [-Math.cos(angle), view.y0, view.y1],
  ]) {
    if (Math.abs(step) < 1e-9) {
      if (low > 0 || high < 0) return null;
      continue;
    }
    near = Math.max(near, Math.min(low / step, high / step));
    far = Math.min(far, Math.max(low / step, high / step));
  }
  return near < far ? { near, far } : null;
}

/** From where to where an arc is on screen along its middle, or null when it is not. Names and markers stay inside. */
export function visiblePart(arc, k, view) {
  const inset = LINE_HEIGHT / 2 / k; // so that the corners of a slanted name are not cut off either
  const reach = visibleReach(arcMiddle(arc), {
    x0: view.x0 + inset,
    x1: view.x1 - inset,
    y0: view.y0 + inset,
    y1: view.y1 - inset,
  });
  const r0 = Math.max(arc.r0, reach?.near ?? Infinity);
  const r1 = Math.min(arc.r1, reach?.far ?? 0);
  return r0 < r1 ? { r0, r1 } : null;
}

/**
 * The name to draw on an arc and the point its middle goes to, or null when it does not fit.
 * `along` names follow the curve; the others point outwards, only as far in as the arc is a line wide.
 * Names stay in the visible part of the arc, so they do not slide off the chart when it is zoomed in.
 */
export function placeName(arc, name, { k, isSkill, measure, view }) {
  const seen = visiblePart(arc, k, view);
  if (!seen) return null;
  const { r0, r1 } = seen;
  const width = arc.x1 - arc.x0;
  const angle = arcMiddle(arc);
  const middle = (r0 + r1) / 2;

  const along = () => {
    if ((r1 - r0) * k < LINE_HEIGHT + 2 * EDGE) return null;
    const text = fitText(name, width * middle * k - 2 * EDGE, measure);
    return text && { text, along: true, angle, r: middle };
  };
  const outwards = () => {
    const inner = Math.max(r0 + EDGE / k, LINE_HEIGHT / (k * width));
    const outer = r1 - (isSkill ? MARKER_ROOM : EDGE) / k;
    const text = fitText(name, (outer - inner) * k, measure);
    if (!text) return null;
    const half = measure(text) / k / 2;
    return { text, along: false, angle, r: isSkill ? outer - half : Math.max(middle, inner + half) };
  };

  const [first, second] = width * middle * k >= ALONG_MINIMUM ? [along, outwards] : [outwards, along];
  const preferred = first();
  if (preferred?.text === name) return preferred;
  const other = second();
  return (other?.text.length ?? 0) > (preferred?.text.length ?? 0) ? other : preferred;
}

/** The furthest zoom to allow, so that names fit even near the centre of a folder with hundreds of skills. */
export function maxZoom(skillCount, outer) {
  const needed = LINE_HEIGHT / ((FULL_TURN / Math.max(1, skillCount)) * outer * 0.4);
  return Math.max(4, Math.min(16, needed));
}

/** Follows the ids from the root as far as they exist, so a search that hides a folder opens its parent. */
export function resolvePath(root, ids) {
  const path = [root];
  for (const id of ids.slice(1)) {
    const next = path[path.length - 1].children?.find((child) => child.data.id === id && child.children?.length);
    if (!next) break;
    path.push(next);
  }
  return path;
}

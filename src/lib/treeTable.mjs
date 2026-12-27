// The rows of the tree table: every folder and skill, with what each Hermes profile has installed and used.
// Plain JS (typed by treeTable.d.mts) so `node --test` can import it directly.

import { STATUSES, statusIn } from './skillStatus.mjs';

const latest = (dates) => dates.reduce((a, b) => (b > a ? b : a), '');
const total = (items, key) => items.reduce((sum, item) => sum + item[key], 0);

function skillCell(profile, skillId) {
  const status = statusIn(profile, skillId);
  const { lastUsed = '', uses = 0 } = status === 'absent' ? {} : profile.skills[skillId];
  return {
    status,
    installed: Number(status !== 'absent'),
    used: Number(status === 'used'),
    unused: Number(status === 'unused'),
    uses,
    lastUsed,
  };
}

const folderCell = (cells) => ({
  status: null,
  installed: total(cells, 'installed'),
  used: total(cells, 'used'),
  unused: total(cells, 'unused'),
  uses: total(cells, 'uses'),
  lastUsed: latest(cells.map(({ lastUsed }) => lastUsed)),
});

/** One entry per folder and skill. `counts` has the skills by status over all the profiles together. */
export function tallyTree(node, profiles, depth = 0) {
  const children = (node.children ?? []).map((child) => tallyTree(child, profiles, depth + 1));
  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  let cells;
  if (node.skillId) {
    cells = profiles.map((profile) => skillCell(profile, node.skillId));
    counts[STATUSES.find((status) => cells.some((cell) => cell.status === status)) ?? 'absent'] = 1;
  } else {
    cells = profiles.map((_, index) => folderCell(children.map((child) => child.cells[index])));
    children.forEach((child) => STATUSES.forEach((status) => (counts[status] += child.counts[status])));
  }
  return {
    node,
    depth,
    children,
    counts,
    cells,
    skills: node.skillId ? 1 : total(children, 'skills'),
    uses: total(cells, 'uses'),
    lastUsed: latest(cells.map(({ lastUsed }) => lastUsed)),
  };
}

const byName = (a, b) =>
  Number(!!a.node.skillId) - Number(!!b.node.skillId) || a.node.name.localeCompare(b.node.name);

const SORTS = {
  uses: (a, b) => b.uses - a.uses,
  lastUsed: (a, b) => (a.lastUsed < b.lastUsed ? 1 : a.lastUsed > b.lastUsed ? -1 : 0),
};

/** `sort` is 'name', 'uses', 'lastUsed' or the index of a profile: its most used first, then what it has installed. */
function order(sort) {
  const compare =
    typeof sort === 'number'
      ? (a, b) => b.cells[sort].uses - a.cells[sort].uses || b.cells[sort].installed - a.cells[sort].installed
      : SORTS[sort] ?? (() => 0);
  return (a, b) => compare(a, b) || byName(a, b);
}

/**
 * The rows to draw below the top one. Only skills with the status `show` are listed (null for all of them), and the
 * folders that contain one. Sorting stays inside each folder, so the tree keeps its shape.
 */
export function listRows(top, { expandedIds, show, sort }) {
  const compare = order(sort);
  const listed = (entry) => (show ? entry.counts[show] : entry.skills);
  const walk = (entry) =>
    entry.children
      .filter((child) => listed(child) > 0)
      .sort(compare)
      .flatMap((child) => {
        const open = !child.node.skillId && expandedIds.has(child.node.id);
        return [{ ...child, open, listed: listed(child) }, ...(open ? walk(child) : [])];
      });
  return walk(top);
}

/** A folder's cell. Until something can be judged it only says what is installed: "0 of 42" would be a verdict. */
export function folderText({ installed, unused, used }) {
  if (installed === 0) return '';
  return used > 0 || unused > 0 ? `${used} of ${installed}` : `${installed} installed`;
}

/** What to know about a profile before reading its column. `top` is its cell in the top row. */
export function profileNote(profile, top) {
  if (top.uses > 0) return top.lastUsed ? `last used ${top.lastUsed}` : 'used, date unknown';
  if (profile.totalUses > 0) return 'no use of these skills';
  return profile.history === 'copied' ? 'cloned, no use yet' : 'no use yet';
}

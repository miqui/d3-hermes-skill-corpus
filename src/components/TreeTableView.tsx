import { useEffect, useMemo, useRef, useState } from 'react';
import { ALL_PROFILES, STATUSES, type SkillMarkers, type SkillStatus } from '../lib/skillStatus.mjs';
import { folderText, listRows, profileNote, tallyTree, type TableRow, type TableSort } from '../lib/treeTable.mjs';
import type { CorpusNode, ProfileSkills } from '../types';
import { markerNote, SkillMarker, skillIdsIn, STATUS_LABELS } from './SkillMarker';

type TreeTableViewProps = {
  tree: CorpusNode;
  expandedIds: Set<string>;
  highlightedSkillIds: Set<string>;
  markers: SkillMarkers | null; // null when switched off
  snapshot: ProfileSkills | null; // null when there is no snapshot
  selectedSkillId: string | null;
  onExpand: (ids: Set<string>) => void;
  onNodeClick: (node: CorpusNode) => void;
};

const NO_PROFILES: ProfileSkills['profiles'] = [];
const INDENT = 18;

const folderIds = (node: CorpusNode): string[] => (node.children ? [node.id, ...node.children.flatMap(folderIds)] : []);

export function TreeTableView({
  expandedIds,
  highlightedSkillIds,
  markers,
  onExpand,
  onNodeClick,
  selectedSkillId,
  snapshot,
  tree,
}: TreeTableViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const revealedSkillIdRef = useRef<string | null>(null);
  const [sortBy, setSortBy] = useState('name'); // 'name', 'uses', 'lastUsed' or `profile:<id>`
  const [status, setStatus] = useState<SkillStatus | null>(null);

  const scope = markers?.scope;
  const profiles = useMemo(
    () => (snapshot && scope ? snapshot.profiles.filter(({ id }) => scope === ALL_PROFILES || scope === id) : NO_PROFILES),
    [scope, snapshot],
  );
  const sorts = new Map<string, TableSort>([
    ['name', 'name'],
    ...(profiles.length > 0 ? ([['uses', 'uses'], ['lastUsed', 'lastUsed']] as const) : []),
    ...profiles.map(({ id }, index) => [`profile:${id}`, index] as const),
  ]);
  // The chosen column may be gone after a change of scope.
  const sortKey = sorts.has(sortBy) ? sortBy : 'name';
  const sort = sorts.get(sortKey) ?? 'name';
  const show = profiles.length > 0 ? status : null;

  const top = useMemo(() => tallyTree(tree, profiles), [profiles, tree]);
  const rows = useMemo(() => listRows(top, { expandedIds, show, sort }), [expandedIds, show, sort, top]);

  // A skill picked elsewhere on the page may be out of sight. Moves this list only, never the page, and only
  // once per selection: the row may not exist until its folder has opened.
  useEffect(() => {
    if (revealedSkillIdRef.current === selectedSkillId) return;
    const scroller = scrollRef.current;
    const row = scroller?.querySelector<HTMLElement>('[data-selected="true"]');
    const header = scroller?.querySelector('thead');
    if (!scroller || !row || !header) return;
    revealedSkillIdRef.current = selectedSkillId;
    const view = scroller.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    const start = view.top + header.getBoundingClientRect().height;
    if (box.top < start) scroller.scrollTop -= start - box.top + 8;
    else if (box.bottom > view.bottom) scroller.scrollTop += box.bottom - view.bottom + 8;
  }, [rows, selectedSkillId]);

  const sortHeader = (key: string, label: string, note?: string) => (
    <th aria-sort={sortKey !== key ? undefined : key === 'name' ? 'ascending' : 'descending'} key={key} scope="col">
      <button onClick={() => setSortBy(sortKey === key ? 'name' : key)} type="button">
        {label}
        {sortKey === key && <span aria-hidden="true">{key === 'name' ? ' ↑' : ' ↓'}</span>}
      </button>
      {note && <small>{note}</small>}
    </th>
  );

  const renderCells = ({ cells, lastUsed, node, uses }: Pick<TableRow, 'cells' | 'lastUsed' | 'node' | 'uses'>) => {
    if (!markers || profiles.length === 0) return null;
    const share = top.uses > 0 ? uses / top.uses : 0;
    const percent = share > 0 && share < 0.01 ? 'under 1%' : `${Math.round(share * 100)}%`;
    return (
      <>
        {cells.map((cell, index) => {
          const { id } = profiles[index];
          const note = node.skillId ? markers.describe(node.skillId, id) : markers.summarize(skillIdsIn(node), id);
          const text = node.skillId ? cell.uses || '' : folderText(cell);
          return (
            <td key={id} title={`${node.name} in ${id}: ${note}`}>
              <span aria-hidden="true" className={cell.used > 0 ? 'tree-cell' : 'tree-cell quiet'}>
                {cell.status && (
                  <svg height="12" viewBox="-6 -6 12 12" width="12">
                    <SkillMarker r={4.5} status={cell.status} />
                  </svg>
                )}
                {text}
              </span>
              <span className="visually-hidden">{note}</span>
            </td>
          );
        })}
        <td className="tree-uses" title={uses > 0 ? `${percent} of the ${top.uses} uses in this table` : undefined}>
          {uses > 0 && (
            <>
              {uses}
              <span aria-hidden="true" className="tree-share">
                <span style={{ width: `${share * 100}%` }} />
              </span>
            </>
          )}
        </td>
        <td>{lastUsed}</td>
      </>
    );
  };

  const renderRow = (row: TableRow) => {
    const { depth, listed, node, open, skills } = row;
    const selected = Boolean(node.skillId) && node.skillId === selectedSkillId;
    const related = Boolean(node.skillId && highlightedSkillIds.has(node.skillId));
    return (
      <tr
        className={[node.skillId ? 'tree-skill' : 'tree-folder', related ? 'related' : ''].filter(Boolean).join(' ')}
        data-id={node.id}
        data-selected={selected}
        key={node.id}
        onClick={() => onNodeClick(node)}
      >
        <th scope="row">
          {/* The row handles the click, so that every cell works. */}
          <button
            aria-expanded={node.skillId ? undefined : open}
            aria-pressed={node.skillId ? selected : undefined}
            style={{ paddingLeft: 10 + (depth - 1) * INDENT }}
            title={[node.name, markerNote(markers, node)].filter(Boolean).join('\n')}
            type="button"
          >
            <span aria-hidden="true" className="tree-caret">
              {node.skillId ? '' : open ? '▾' : '▸'}
            </span>
            <span className="tree-name">{node.name}</span>
            {!node.skillId && <span className="tree-count">{show ? `${listed} of ${skills}` : skills}</span>}
          </button>
        </th>
        {renderCells(row)}
      </tr>
    );
  };

  return (
    <div className="tree-table">
      <div className="tree-table-bar">
        {profiles.length > 0 && (
          <label>
            <span>Show</span>
            <select onChange={(event) => setStatus((event.target.value || null) as SkillStatus | null)} value={status ?? ''}>
              <option value="">all skills ({top.skills})</option>
              {STATUSES.map((option) => (
                <option key={option} value={option}>
                  {STATUS_LABELS[option]} ({top.counts[option]})
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="tree-table-actions">
          <button onClick={() => onExpand(new Set(folderIds(tree)))} type="button">
            Open all
          </button>
          <button onClick={() => onExpand(new Set([tree.id]))} type="button">
            Close all
          </button>
        </div>
      </div>

      <div className="tree-table-scroll" ref={scrollRef}>
        <table style={{ minWidth: 250 + (profiles.length > 0 ? profiles.length * 104 + 180 : 0) }}>
          <caption className="visually-hidden">Skills by folder, with what each Hermes profile has installed and used</caption>
          <colgroup>
            <col />
            {profiles.map(({ id }) => (
              <col key={id} style={{ width: 104 }} />
            ))}
            {profiles.length > 0 && <col style={{ width: 84 }} />}
            {profiles.length > 0 && <col style={{ width: 96 }} />}
          </colgroup>
          <thead>
            <tr>
              {sortHeader('name', 'Skill')}
              {profiles.map((profile, index) => sortHeader(`profile:${profile.id}`, profile.id, profileNote(profile, top.cells[index])))}
              {profiles.length > 0 && sortHeader('uses', 'Uses')}
              {profiles.length > 0 && sortHeader('lastUsed', 'Last used')}
            </tr>
            <tr className="tree-total">
              <th scope="row">
                All skills <span className="tree-count">{show ? `${top.counts[show]} of ${top.skills}` : top.skills}</span>
              </th>
              {renderCells(top)}
            </tr>
          </thead>
          <tbody>
            {rows.map(renderRow)}
            {rows.length === 0 && (
              <tr className="tree-none">
                <td colSpan={profiles.length + 3}>No skills with this status.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {snapshot && profiles.length > 0 && (
        <p className="muted">
          Folders show how many of a profile’s installed skills it has used, once there is enough use to judge. Skills show
          their marker and number of uses. Snapshot from {new Date(snapshot.generatedAt).toLocaleString()}: to catch up with
          new activity, run <code>npm run profiles:snapshot</code> and reload the page.
        </p>
      )}
    </div>
  );
}

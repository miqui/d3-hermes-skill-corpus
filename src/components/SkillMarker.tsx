import type { Selection } from 'd3';
import type { CorpusNode, ProfileSkills } from '../types';
import { ALL_PROFILES, markerPath, STATUSES, type SkillMarkers, type SkillStatus } from '../lib/skillStatus.mjs';

export const STATUS_LABELS: Record<SkillStatus, string> = {
  used: 'Used',
  unused: 'Installed, never used',
  untried: 'Installed, too early to judge',
  disabled: 'Disabled',
  absent: 'Not installed',
};

export function SkillMarker({ r, status, x = 0, y = 0 }: { status: SkillStatus; r: number; x?: number; y?: number }) {
  if (status === 'absent') return null;
  return <path className={`skill-marker ${status}`} d={markerPath(status)} transform={`translate(${x},${y}) scale(${r})`} />;
}

/** For the views drawn by d3: sets the shape only, so positions and zoom stay as they are. */
export function paintMarkers<Datum>(
  selection: Selection<SVGPathElement, Datum, SVGGElement, unknown>,
  markers: SkillMarkers | null,
  skillIdOf: (datum: Datum) => string | undefined,
) {
  const status = (datum: Datum) => markers?.status(skillIdOf(datum) ?? '') ?? 'absent';
  selection.attr('class', (datum) => `skill-marker ${status(datum)}`).attr('d', (datum) => markerPath(status(datum)));
}

export const skillIdsIn = (node: CorpusNode): string[] =>
  node.skillId ? [node.skillId] : node.children?.flatMap(skillIdsIn) ?? [];

/** Tooltip line for a skill or a folder in the tree-shaped views. */
export function markerNote(markers: SkillMarkers | null, node: CorpusNode) {
  if (!markers) return '';
  return node.skillId ? markers.describe(node.skillId) : markers.summarize(skillIdsIn(node));
}

type MarkerBarProps = {
  snapshot: ProfileSkills | null; // null when there is no snapshot
  markers: SkillMarkers | null; // null when switched off
  onScopeChange: (scope: string | null) => void;
  visibleSkillIds: Set<string>;
};

export function MarkerBar({ markers, onScopeChange, snapshot, visibleSkillIds }: MarkerBarProps) {
  if (!snapshot) {
    return (
      <p className="marker-bar muted">
        To mark installed, disabled and used skills, run <code>npm run profiles:snapshot</code>, then reload the page.
      </p>
    );
  }

  const counts = markers?.count(visibleSkillIds);
  const inScope = snapshot.profiles.filter(({ id }) => markers && (markers.scope === ALL_PROFILES || markers.scope === id));

  return (
    <div className="marker-bar">
      <label>
        <span>Mark skills in</span>
        <select onChange={(event) => onScopeChange(event.target.value || null)} value={markers?.scope ?? ''}>
          <option value={ALL_PROFILES}>all profiles</option>
          {snapshot.profiles.map(({ id }) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
          <option value="">no markers</option>
        </select>
      </label>
      {counts &&
        STATUSES.map((status) => (
          <span className="marker-key" key={status}>
            {status !== 'absent' && (
              <svg aria-hidden="true" height="14" viewBox="-7 -7 14 14" width="14">
                <SkillMarker r={5} status={status} />
              </svg>
            )}
            {STATUS_LABELS[status]} <strong>{counts[status]}</strong>
          </span>
        ))}
      {inScope.length > 0 && (
        <p className="muted">
          Recorded use:{' '}
          {inScope
            .map((profile) => {
              const lastOn = profile.lastUsed ? `, last on ${profile.lastUsed}` : '';
              const total = profile.totalUses > 0 ? `${profile.totalUses}${lastOn}` : 'none of its own';
              return `${profile.id} ${total}`;
            })
            .join(' · ')}
        </p>
      )}
    </div>
  );
}

import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { SkillMarkers } from '../lib/skillStatus.mjs';
import type { ProfileFit, ProfileRoles, SkillRecord } from '../types';
import {
  BAND_LABELS,
  FitTooltip,
  MissingRoles,
  points,
  tooltipPosition,
  twinOf,
  wordsNote,
  type TooltipState,
} from './profileFitShared';
import { SkillMarker } from './SkillMarker';

type ProfileFitViewProps = {
  skills: SkillRecord[];
  roles: ProfileRoles | null; // null when there is no snapshot
  fitBySkillId: Map<string, ProfileFit[]> | null;
  markers: SkillMarkers | null; // null when switched off
  searching: boolean;
  selectedSkillId: string | null;
  onSelectSkill: (skillId: string) => void;
};

const TOP_LEVEL = 'top level';

// One hue from pale to dark, five points per step. Real scores rarely pass 60, so the last step is "60 or more".
const RAMP = [
  '#eaf3fe', '#cce3fd', '#b6d5f8', '#9dc8f7', '#84b9f3', '#6aabf1', '#519ced',
  '#338ced', '#257de0', '#2370cd', '#1b64be', '#1757ac', '#0f4a96',
];
const STEP_SIZE = 5;
const FIRST_DARK_STEP = 9; // from here white text is easier to read than black

function cellStyle(value: number) {
  const step = Math.min(RAMP.length - 1, Math.floor(value / STEP_SIZE));
  return { background: RAMP[step], color: step >= FIRST_DARK_STEP ? '#fff' : '#000' };
}

const categoryOf = (skill: SkillRecord) => skill.categoryPath[0] ?? TOP_LEVEL;

function groupByCategory(skills: SkillRecord[]) {
  const groups = new Map<string, SkillRecord[]>();
  skills.forEach((skill) => {
    const category = categoryOf(skill);
    groups.set(category, [...(groups.get(category) ?? []), skill]);
  });
  return [...groups].sort(
    ([a], [b]) => Number(a === TOP_LEVEL) - Number(b === TOP_LEVEL) || a.localeCompare(b),
  );
}

export function ProfileFitView({
  fitBySkillId,
  markers,
  onSelectSkill,
  roles,
  searching,
  selectedSkillId,
  skills,
}: ProfileFitViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const revealedSkillIdRef = useRef<string | null>(null);
  const [openCategories, setOpenCategories] = useState<Set<string>>(new Set());
  const [rankedProfileId, setRankedProfileId] = useState<string | null>(null);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  const groups = useMemo(() => groupByCategory(skills), [skills]);
  const profiles = roles?.profiles ?? [];
  const rankedIndex = profiles.findIndex((profile) => profile.id === rankedProfileId);

  // Open the category of a newly selected skill, and every match while searching.
  useEffect(() => {
    const selected = skills.find((skill) => skill.id === selectedSkillId);
    if (!searching && !selected) return;
    setOpenCategories((current) => {
      const next = new Set(current);
      if (selected) next.add(categoryOf(selected));
      if (searching) skills.forEach((skill) => next.add(categoryOf(skill)));
      return next;
    });
  }, [searching, selectedSkillId, skills]);

  // A skill picked elsewhere on the page may be out of sight. Moves this list only, never the page, and only
  // once per selection: the row may not exist until its category has opened.
  useEffect(() => {
    if (revealedSkillIdRef.current === selectedSkillId) return;
    const scroller = scrollRef.current;
    const row = scroller?.querySelector<HTMLElement>('[data-selected="true"]');
    const header = scroller?.querySelector('thead');
    if (!scroller || !row || !header) return;
    revealedSkillIdRef.current = selectedSkillId;
    const view = scroller.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    const top = view.top + header.getBoundingClientRect().height;
    if (box.top < top) scroller.scrollTop -= top - box.top + 8;
    else if (box.bottom > view.bottom) scroller.scrollTop += box.bottom - view.bottom + 8;
  }, [openCategories, rankedProfileId, selectedSkillId]);

  if (!roles || !fitBySkillId) return <MissingRoles />;

  const fitsOf = (skill: SkillRecord) => fitBySkillId.get(skill.id) ?? [];
  const toggleCategory = (category: string) =>
    setOpenCategories((current) => {
      const next = new Set(current);
      if (!next.delete(category)) next.add(category);
      return next;
    });
  const showTooltip = (event: PointerEvent, text: Omit<TooltipState, 'x' | 'y'>) =>
    setTooltip({ ...text, ...tooltipPosition(event) });

  const renderSkill = (skill: SkillRecord, nested: boolean) => (
    <tr
      className={`fit-skill${nested ? ' nested' : ''}`}
      data-selected={skill.id === selectedSkillId}
      key={skill.id}
    >
      <th scope="row">
        <button aria-pressed={skill.id === selectedSkillId} onClick={() => onSelectSkill(skill.id)} type="button">
          {skill.name}
          {!nested && <small>{skill.categoryPath.join(' / ') || TOP_LEVEL}</small>}
        </button>
      </th>
      {fitsOf(skill).map((fit, index) => {
        const value = points(fit);
        const note = wordsNote(fit);
        const status = markers?.describe(skill.id, profiles[index].id);
        return (
          <td
            className="fit-cell"
            key={profiles[index].id}
            onClick={() => onSelectSkill(skill.id)}
            onPointerLeave={() => setTooltip(null)}
            onPointerMove={(event) =>
              showTooltip(event, {
                title: skill.name,
                detail: `${BAND_LABELS[fit.band]} for ${profiles[index].id}: ${value}`,
                note,
                status,
              })
            }
            style={cellStyle(value)}
          >
            {value}
            {markers && (
              <svg aria-hidden="true" className="cell-marker" height="12" viewBox="-6 -6 12 12" width="12">
                <SkillMarker r={4} status={markers.status(skill.id, profiles[index].id)} />
              </svg>
            )}
            <span className="visually-hidden">
              . {note} {status}
            </span>
          </td>
        );
      })}
    </tr>
  );

  const renderCategory = ([category, members]: [string, SkillRecord[]]) => {
    const open = openCategories.has(category);
    return [
      <tr className="fit-category" key={`category:${category}`}>
        <th scope="row">
          <button
            aria-expanded={open}
            onClick={() => toggleCategory(category)}
            type="button"
          >
            {open ? '▾' : '▸'} {category} <span>({members.length})</span>
          </button>
        </th>
        {profiles.map((profile, index) => {
          const best = members.reduce((a, b) => (fitsOf(b)[index].score > fitsOf(a)[index].score ? b : a));
          const good = members.filter((skill) => ['medium', 'strong'].includes(fitsOf(skill)[index].band)).length;
          const value = points(fitsOf(best)[index]);
          const status = markers?.summarize(members.map((skill) => skill.id), profile.id);
          const note = `Best: ${best.name}. ${good} of ${members.length} skills are a medium or strong fit.`;
          return (
            <td
              className="fit-cell"
              key={profile.id}
              onClick={() => toggleCategory(category)}
              onPointerLeave={() => setTooltip(null)}
              onPointerMove={(event) =>
                showTooltip(event, { title: category, detail: `Best fit for ${profile.id}: ${value}`, note, status })
              }
              style={cellStyle(value)}
            >
              {value}
              <span className="visually-hidden">
                . {note} {status}
              </span>
            </td>
          );
        })}
      </tr>,
      ...(open ? members.map((skill) => renderSkill(skill, true)) : []),
    ];
  };

  const ranked =
    rankedIndex < 0
      ? null
      : skills
          .filter((skill) => fitsOf(skill)[rankedIndex].band !== 'none')
          .sort((a, b) => fitsOf(b)[rankedIndex].score - fitsOf(a)[rankedIndex].score);

  return (
    <div className="profile-fit">
      <div className="profile-fit-bar">
        <div className="profile-fit-legend">
          <span>Fit score</span>
          <span>0</span>
          <span aria-hidden="true" className="fit-ramp">
            {RAMP.map((color) => (
              <span key={color} style={{ background: color }} />
            ))}
          </span>
          <span>{(RAMP.length - 1) * STEP_SIZE}+</span>
          <span>Darker is a stronger fit</span>
        </div>
        <div className="profile-fit-actions">
          {ranked ? (
            <button onClick={() => setRankedProfileId(null)} type="button">
              Back to categories
            </button>
          ) : (
            <>
              <button onClick={() => setOpenCategories(new Set(groups.map(([category]) => category)))} type="button">
                Open all
              </button>
              <button onClick={() => setOpenCategories(new Set())} type="button">
                Close all
              </button>
            </>
          )}
        </div>
      </div>

      <div className="profile-fit-scroll" onScroll={() => setTooltip(null)} ref={scrollRef}>
        <table>
          <caption className="visually-hidden">How closely each skill matches each profile’s role description</caption>
          <thead>
            <tr>
              <th scope="col">
                {ranked ? `${ranked.length} skills for ${rankedProfileId}, best fit first` : 'Skill'}
                {!ranked && <small>category rows show their best skill</small>}
              </th>
              {profiles.map((profile, index) => {
                const twin = twinOf(profiles, index);
                return (
                  <th aria-sort={index === rankedIndex ? 'descending' : undefined} key={profile.id} scope="col">
                    <button
                      onClick={() => setRankedProfileId(index === rankedIndex ? null : profile.id)}
                      title={`Role: ${profile.description}`}
                      type="button"
                    >
                      {profile.id}
                      {index === rankedIndex && ' ↓'}
                    </button>
                    {twin && <small>same role as {twin.id}</small>}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {ranked ? ranked.map((skill) => renderSkill(skill, false)) : groups.flatMap(renderCategory)}
          </tbody>
        </table>
      </div>

      <p className="muted">
        Fit is based on matching words, not on what each profile has installed. A row of low scores means no role description
        comes close to that skill. Roles saved {new Date(roles.generatedAt).toLocaleDateString()}.
      </p>

      <FitTooltip tooltip={tooltip} />
    </div>
  );
}

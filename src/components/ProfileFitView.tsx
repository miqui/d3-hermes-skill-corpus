import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { ProfileFit, ProfileRoles, SkillRecord } from '../types';

type ProfileFitViewProps = {
  skills: SkillRecord[];
  roles: ProfileRoles | null; // null when there is no snapshot
  fitBySkillId: Map<string, ProfileFit[]> | null;
  searching: boolean;
  selectedSkillId: string | null;
  onSelectSkill: (skillId: string) => void;
};

type Tooltip = { x: number; y: number; skill: string; profile: string; fit: ProfileFit };

const TOP_LEVEL = 'top level';
const TOOLTIP_WIDTH = 260;
const TOOLTIP_HEIGHT = 110;
const MIX_BANDS = ['strong', 'medium', 'weak'] as const;
const BAND_LABELS: Record<ProfileFit['band'], string> = {
  none: 'Little or no match',
  weak: 'Weak fit',
  medium: 'Medium fit',
  strong: 'Strong fit',
};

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
  const [tooltip, setTooltip] = useState<Tooltip | null>(null);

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

  if (!roles || !fitBySkillId) {
    return (
      <div className="tree-empty-state">
        <p>
          No profile role descriptions found. Run <code>npm run profiles:snapshot</code>, then reload the page.
        </p>
      </div>
    );
  }

  const fitsOf = (skill: SkillRecord) => fitBySkillId.get(skill.id) ?? [];
  const showTooltip = (event: PointerEvent, skill: SkillRecord, index: number) => {
    setTooltip({
      x: Math.max(8, Math.min(event.clientX + 14, window.innerWidth - TOOLTIP_WIDTH - 8)),
      y: Math.min(event.clientY + 14, window.innerHeight - TOOLTIP_HEIGHT),
      skill: skill.name,
      profile: profiles[index].id,
      fit: fitsOf(skill)[index],
    });
  };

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
      {fitsOf(skill).map((fit, index) => (
        <td
          className={`fit-cell fit-${fit.band}`}
          key={profiles[index].id}
          onClick={() => onSelectSkill(skill.id)}
          onPointerLeave={() => setTooltip(null)}
          onPointerMove={(event) => showTooltip(event, skill, index)}
        >
          <span className="visually-hidden">
            {BAND_LABELS[fit.band]}
            {fit.words.length > 0 && `: ${fit.words.join(', ')}`}
          </span>
        </td>
      ))}
    </tr>
  );

  const renderCategory = ([category, members]: [string, SkillRecord[]]) => {
    const open = openCategories.has(category);
    return [
      <tr className="fit-category" key={`category:${category}`}>
        <th scope="row">
          <button
            aria-expanded={open}
            onClick={() =>
              setOpenCategories((current) => {
                const next = new Set(current);
                if (!next.delete(category)) next.add(category);
                return next;
              })
            }
            type="button"
          >
            {open ? '▾' : '▸'} {category} <span>({members.length})</span>
          </button>
        </th>
        {profiles.map((profile, index) => {
          const count = (band: ProfileFit['band']) =>
            members.filter((skill) => fitsOf(skill)[index]?.band === band).length;
          const good = count('strong') + count('medium');
          return (
            <td className="fit-summary" key={profile.id}>
              <span aria-hidden="true">{good || '–'}</span>
              <span className="visually-hidden">
                {good} of {members.length} a medium or strong fit
              </span>
              <div className="fit-mix">
                {MIX_BANDS.map((band) => (
                  <div
                    className={`fit-${band}`}
                    key={band}
                    style={{ width: `${(count(band) / members.length) * 100}%` }}
                  />
                ))}
              </div>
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
          {(['none', 'weak', 'medium', 'strong'] as const).map((band) => (
            <span key={band}>
              <span className={`fit-swatch ${band === 'none' ? 'none' : `fit-${band}`}`} />
              {BAND_LABELS[band]}
            </span>
          ))}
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
                {!ranked && <small>category rows count medium and strong fits</small>}
              </th>
              {profiles.map((profile, index) => {
                const twin = profiles.slice(0, index).find((other) => other.description === profile.description);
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
        Based on matching words, not on what each profile has installed. A blank row means no role description comes
        close to that skill. Roles saved {new Date(roles.generatedAt).toLocaleDateString()}.
      </p>

      {/* On <body>, because the panel's backdrop-filter would offset fixed positions inside it. */}
      {tooltip && createPortal(
        <div className="fit-tooltip" style={{ left: tooltip.x, top: tooltip.y }}>
          <strong>{tooltip.skill}</strong>
          {BAND_LABELS[tooltip.fit.band]} for {tooltip.profile}
          <span>
            {tooltip.fit.words.length > 0
              ? `Matching words: ${tooltip.fit.words.slice(0, 6).join(', ')}`
              : 'The role description shares no words with this skill.'}
          </span>
        </div>,
        document.body,
      )}
    </div>
  );
}

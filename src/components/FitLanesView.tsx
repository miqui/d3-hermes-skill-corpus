import { useMemo, useState, type PointerEvent } from 'react';
import { line, scaleLinear } from 'd3';
import { LINK_MINIMUM, placeLabels, swarmOffsets, type Point } from '../lib/profileLayouts.mjs';
import type { SkillRecord } from '../types';
import {
  BAND_LABELS,
  FitTooltip,
  LABEL_SIZE,
  labelWidth,
  MissingRoles,
  points,
  tooltipPosition,
  twinOf,
  useElementSize,
  wordsNote,
  type ProfileDiagramProps,
  type TooltipState,
} from './profileFitShared';
import { SkillMarker } from './SkillMarker';

const SHOWN_MINIMUM = 0.1; // a weak fit, see fitBand
const DOT_RADIUS = 5.5; // leaves a ring of fit colour around the marker
const AXIS_HEIGHT = 30;
const NAME_WIDTH = 132;
const RIGHT_SPACE = 24;
const MIN_WIDTH = 640;
const MIN_LANE_HEIGHT = 110;
const NAMED_PER_LANE = 9; // only the strongest, and only those with room for a name
const TICKS: [number, string][] = [
  [0.1, '10 · weak'],
  [0.25, '25 · medium'],
  [0.4, '40 · strong'],
  [0.6, '60'],
  [0.8, '80'],
];

type LaneDot = Point & { skill: SkillRecord; score: number; kind: '' | ' shared' | ' weak' };

const linePath = line<Point>((point) => point.x, (point) => point.y);
const shorten = (text: string) => (text.length > 15 ? `${text.slice(0, 14)}…` : text);

export function FitLanesView({
  fitBySkillId,
  markers,
  onSelectSkill,
  roles,
  selectedSkillId,
  skills,
  visibleSkillIds,
}: ProfileDiagramProps) {
  const { height: wrapperHeight, setElement, width: wrapperWidth } = useElementSize<HTMLDivElement>();
  const [hoveredSkillId, setHoveredSkillId] = useState<string | null>(null);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  const laneCount = roles?.profiles.length ?? 0;
  const width = Math.max(MIN_WIDTH, wrapperWidth);
  const laneHeight = Math.max(MIN_LANE_HEIGHT, (wrapperHeight - AXIS_HEIGHT) / Math.max(1, laneCount));
  const height = AXIS_HEIGHT + laneHeight * laneCount;

  // Laid out over every skill, so a search hides dots without moving the rest.
  const layout = useMemo(() => {
    if (!fitBySkillId || !wrapperWidth) return null;
    const best = Math.max(0.6, ...[...fitBySkillId.values()].flatMap((fits) => fits.map((fit) => fit.score)));
    const x = scaleLinear([SHOWN_MINIMUM, best], [NAME_WIDTH + 12, width - RIGHT_SPACE]);
    const lanes = Array.from({ length: laneCount }, (_, lane) => {
      const centre = AXIS_HEIGHT + laneHeight * (lane + 0.5);
      const shown = skills.flatMap((skill) => {
        const fits = fitBySkillId.get(skill.id) ?? [];
        const score = fits[lane]?.score ?? 0;
        return score >= SHOWN_MINIMUM ? [{ skill, fits, score }] : [];
      });
      const xs = shown.map(({ score }) => x(score));
      const offsets = swarmOffsets(xs, DOT_RADIUS + 0.5, laneHeight / 2 - DOT_RADIUS - 4);
      return shown.map(({ fits, score, skill }, index): LaneDot => {
        const isShared = fits.filter((fit) => fit.score >= LINK_MINIMUM).length > 1;
        const kind = score < LINK_MINIMUM ? ' weak' : isShared ? ' shared' : '';
        return { skill, score, kind, x: xs[index], y: centre + offsets[index] };
      });
    });
    return { best, lanes, x };
  }, [fitBySkillId, laneCount, laneHeight, skills, width, wrapperWidth]);

  const lanes = useMemo(
    () => layout?.lanes.map((dots) => dots.filter((dot) => visibleSkillIds.has(dot.skill.id))) ?? [],
    [layout, visibleSkillIds],
  );

  const labels = useMemo(
    () =>
      lanes.map((dots, lane) => {
        const top = AXIS_HEIGHT + laneHeight * lane;
        const ordered = [...dots].sort((a, b) => b.score - a.score);
        return placeLabels(
          ordered.map((dot, rank) => ({
            id: dot.skill.id,
            x: dot.x,
            y: dot.y,
            r: DOT_RADIUS,
            labelWidth: rank < NAMED_PER_LANE && dot.score >= LINK_MINIMUM ? labelWidth(dot.skill.name) : 0,
          })),
          {
            bounds: { x0: NAME_WIDTH, x1: width - 4, y0: top + 3, y1: top + laneHeight - 3 },
            height: LABEL_SIZE + 3,
            limit: NAMED_PER_LANE,
          },
        );
      }),
    [laneHeight, lanes, width],
  );

  if (!roles || !fitBySkillId) return <MissingRoles />;

  const { profiles } = roles;
  const visibleSkills = skills.filter((skill) => visibleSkillIds.has(skill.id));
  const focusId = hoveredSkillId ?? selectedSkillId;
  const focusDots = lanes.flatMap((dots) => dots.filter((dot) => dot.skill.id === focusId));
  const dimmed = hoveredSkillId ? ' dimmed' : '';

  const hover = (event: PointerEvent, dot: LaneDot, lane: number) => {
    const fits = fitBySkillId.get(dot.skill.id) ?? [];
    setHoveredSkillId(dot.skill.id);
    setTooltip({
      title: dot.skill.name,
      detail: `${BAND_LABELS[fits[lane].band]} for ${profiles[lane].id}: ${points(fits[lane])}`,
      note: wordsNote(fits[lane]),
      status: markers?.describe(dot.skill.id, profiles[lane].id),
      ...tooltipPosition(event),
    });
  };
  const leave = () => {
    setHoveredSkillId(null);
    setTooltip(null);
  };

  return (
    <div className="fit-diagram">
      <div className="profile-fit-bar">
        <div className="profile-fit-legend">
          <span className="fit-key">Fits this profile only</span>
          <span className="fit-key shared">Also fits another profile</span>
          <span className="fit-key weak">Weak fit here</span>
        </div>
      </div>

      <div className="fit-diagram-wrapper lanes" onScroll={leave} ref={setElement}>
        {layout && (
          <svg
            aria-label="Skills placed by fit score, one lane per profile. The Profile fit view has the same data as a table."
            height={height}
            role="group"
            width={width}
          >
            {TICKS.filter(([score]) => score <= layout.best).map(([score, label]) => (
              <g key={score}>
                <line className="lane-line" x1={layout.x(score)} x2={layout.x(score)} y1={AXIS_HEIGHT} y2={height} />
                <text className="lane-tick" textAnchor={score === SHOWN_MINIMUM ? 'start' : 'middle'} x={layout.x(score)} y={20}>
                  {label}
                </text>
              </g>
            ))}
            {profiles.map((profile, lane) => {
              const top = AXIS_HEIGHT + laneHeight * lane;
              const good = lanes[lane].filter((dot) => dot.score >= LINK_MINIMUM).length;
              const twin = twinOf(profiles, lane);
              return (
                <g key={profile.id}>
                  <line className="lane-line" x1={0} x2={width} y1={top} y2={top} />
                  <g transform={`translate(14,${top + laneHeight / 2})`}>
                    <title>{`${profile.id}: ${profile.description}`}</title>
                    <text className="lane-name" y={-10}>
                      {shorten(profile.id)}
                    </text>
                    <text className="lane-tick" y={8}>
                      {good} medium+
                    </text>
                    <text className="lane-tick" y={24}>
                      {visibleSkills.length - lanes[lane].length} under 10
                    </text>
                    {twin && (
                      <text className="lane-tick" y={40}>
                        same as {shorten(twin.id)}
                      </text>
                    )}
                  </g>
                </g>
              );
            })}
            {focusDots.length > 1 && (
              <path className={`lane-focus${hoveredSkillId ? ' hovered' : ''}`} d={linePath(focusDots) ?? undefined} />
            )}
            {lanes.map((dots, lane) => (
              <g key={profiles[lane].id}>
                {dots.map((dot) => (
                  <circle
                    className={`fit-dot${dot.kind}${dot.skill.id === selectedSkillId ? ' selected' : ''}${
                      dot.skill.id === hoveredSkillId ? '' : dimmed
                    }`}
                    cx={dot.x}
                    cy={dot.y}
                    key={dot.skill.id}
                    onClick={() => onSelectSkill(dot.skill.id)}
                    onPointerLeave={leave}
                    onPointerMove={(event) => hover(event, dot, lane)}
                    r={dot.skill.id === focusId ? DOT_RADIUS + 1.5 : DOT_RADIUS}
                  />
                ))}
                {markers &&
                  dots.map((dot) => (
                    <g className={dot.skill.id === hoveredSkillId ? undefined : dimmed.trim()} key={dot.skill.id}>
                      <SkillMarker r={2.3} status={markers.status(dot.skill.id, profiles[lane].id)} x={dot.x} y={dot.y} />
                    </g>
                  ))}
                {dots.map((dot) => {
                  const corner = labels[lane].get(dot.skill.id);
                  return (
                    corner && (
                      <text
                        className={`fit-dot-label${dimmed}`}
                        key={dot.skill.id}
                        strokeWidth={3}
                        x={corner.x}
                        y={corner.y + LABEL_SIZE}
                      >
                        {dot.skill.name}
                      </text>
                    )
                  );
                })}
              </g>
            ))}
            {hoveredSkillId &&
              focusDots.map((dot) => (
                <text className="lane-score" key={dot.y} textAnchor="middle" x={dot.x} y={dot.y - DOT_RADIUS - 6}>
                  {Math.round(dot.score * 100)}
                </text>
              ))}
          </svg>
        )}
      </div>

      <p className="muted">
        {layout &&
          selectedSkillId &&
          !layout.lanes.some((dots) => dots.some((dot) => dot.skill.id === selectedSkillId)) &&
          `${skills.find((skill) => skill.id === selectedSkillId)?.name} is selected but scores under 10 for every profile, so it is not drawn. `}
        Fit is based on matching words, not on what each profile has installed. Scores under 10 are counted, not drawn. Roles
        saved {new Date(roles.generatedAt).toLocaleDateString()}.
      </p>
      <FitTooltip tooltip={tooltip} />
    </div>
  );
}

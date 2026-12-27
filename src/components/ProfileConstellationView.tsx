import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { select, zoom, zoomIdentity, type ZoomBehavior } from 'd3';
import { layoutConstellation, placeLabels, type Point, type SkillDot } from '../lib/profileLayouts.mjs';
import {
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

const HUB_RADIUS = 30;
const LABEL_HEIGHT = LABEL_SIZE + 3;
const LABEL_LIMIT = 22; // at normal zoom
const MAX_ZOOM = 6;

function linkPath(hub: Point, dot: Point) {
  // A slight bend, so links that run the same way stay apart.
  const bendX = (hub.x + dot.x) / 2 + (dot.y - hub.y) * 0.1;
  const bendY = (hub.y + dot.y) / 2 - (dot.x - hub.x) * 0.1;
  return `M${hub.x},${hub.y}Q${bendX},${bendY} ${dot.x},${dot.y}`;
}

export function ProfileConstellationView({
  fitBySkillId,
  markers,
  onSelectSkill,
  roles,
  selectedSkillId,
  skills,
  visibleSkillIds,
}: ProfileDiagramProps) {
  const { element: svg, height, setElement, width } = useElementSize<SVGSVGElement>();
  const zoomRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const [transform, setTransform] = useState(zoomIdentity);
  const [hoveredSkillId, setHoveredSkillId] = useState<string | null>(null);
  const [hoveredHub, setHoveredHub] = useState<number | null>(null);
  const [pinnedHub, setPinnedHub] = useState<number | null>(null);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  const nameById = useMemo(() => new Map(skills.map((skill) => [skill.id, skill.name])), [skills]);

  // Laid out over every skill, so a search hides dots without moving the rest.
  const layout = useMemo(() => {
    if (!roles || !fitBySkillId || !width || !height) return null;
    return layoutConstellation(skills, fitBySkillId, roles.profiles.length, width, height, HUB_RADIUS);
  }, [fitBySkillId, height, roles, skills, width]);
  const dots = useMemo(
    () => layout?.nodes.filter((dot) => visibleSkillIds.has(dot.id)) ?? [],
    [layout, visibleSkillIds],
  );

  useEffect(() => {
    if (!svg) return;
    const behavior = zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.5, MAX_ZOOM])
      .on('zoom', (event) => {
        setTransform(event.transform);
        setTooltip(null);
      });
    zoomRef.current = behavior;
    const selection = select(svg);
    selection.call(behavior);
    return () => {
      selection.interrupt().on('.zoom', null);
    };
  }, [svg]);

  const zoomBy = (factor: number) => {
    if (svg && zoomRef.current) select(svg).transition().duration(200).call(zoomRef.current.scaleBy, factor);
  };
  const resetZoom = () => {
    if (svg && zoomRef.current) select(svg).transition().duration(300).call(zoomRef.current.transform, zoomIdentity);
  };

  const activeHub = hoveredHub ?? pinnedHub;
  const isActive = useCallback(
    (dot: SkillDot) => {
      if (hoveredSkillId) return dot.id === hoveredSkillId;
      return activeHub === null || dot.profiles.includes(activeHub);
    },
    [activeHub, hoveredSkillId],
  );

  // Placed in screen units: names keep their size, so zooming in makes room for more of them.
  const { k } = transform;
  const labels = useMemo(() => {
    if (!layout) return new Map<string, Point>();
    const important = (dot: SkillDot) => (activeHub === null || dot.profiles.includes(activeHub) ? 1 : 0);
    const ordered = [...dots].sort(
      (a, b) =>
        Number(b.id === selectedSkillId) - Number(a.id === selectedSkillId) ||
        important(b) - important(a) ||
        b.score - a.score,
    );
    return placeLabels(
      ordered.map((dot) => ({
        id: dot.id,
        x: dot.x * k,
        y: dot.y * k,
        r: dot.r * k,
        labelWidth: important(dot) || dot.id === selectedSkillId ? labelWidth(nameById.get(dot.id) ?? '') : 0,
      })),
      {
        bounds: { x0: 4, x1: width * k - 4, y0: 4, y1: height * k - 4 },
        height: LABEL_HEIGHT,
        limit: Math.round(LABEL_LIMIT * k * k),
        obstacles: layout.hubs.map((hub, index) => {
          const half = Math.max(HUB_RADIUS * k, labelWidth(roles?.profiles[index].id ?? '') * 0.75 * k);
          return {
            x0: hub.x * k - half,
            x1: hub.x * k + half,
            y0: (hub.y - HUB_RADIUS - 24) * k,
            y1: (hub.y + HUB_RADIUS) * k,
          };
        }),
      },
    );
  }, [activeHub, dots, height, k, layout, nameById, roles, selectedSkillId, width]);

  if (!roles || !fitBySkillId) return <MissingRoles />;

  const { profiles } = roles;
  const linkedIds = new Set(layout?.nodes.map((dot) => dot.id));
  const unlinked = layout ? skills.filter((skill) => visibleSkillIds.has(skill.id) && !linkedIds.has(skill.id)) : [];
  const sharedCount = dots.filter((dot) => dot.profiles.length > 1).length;
  const selectedIsUnlinked = Boolean(layout && selectedSkillId && !linkedIds.has(selectedSkillId));

  const hoverSkill = (event: PointerEvent, dot: SkillDot) => {
    const fits = fitBySkillId.get(dot.id) ?? [];
    setHoveredSkillId(dot.id);
    setTooltip({
      title: nameById.get(dot.id) ?? dot.id,
      detail: dot.profiles.map((index) => `${profiles[index].id} ${points(fits[index])}`).join(' · '),
      note: wordsNote(fits[dot.profiles[0]]),
      status: markers?.describe(dot.id),
      ...tooltipPosition(event),
    });
  };
  const leave = () => {
    setHoveredSkillId(null);
    setHoveredHub(null);
    setTooltip(null);
  };
  const togglePin = (index: number) => setPinnedHub((current) => (current === index ? null : index));

  return (
    <div className="fit-diagram">
      <div className="profile-fit-bar">
        <div className="profile-fit-legend">
          <span className="fit-key">{dots.length - sharedCount} fit one profile</span>
          <span className="fit-key shared">{sharedCount} shared by two or more</span>
          <span>Bigger dot, thicker link: stronger fit</span>
        </div>
      </div>

      <div className="fit-diagram-wrapper">
        <svg
          aria-label="Skills linked to the profiles whose role they fit. The Profile fit view has the same data as a table."
          className="constellation-svg"
          onClick={() => setPinnedHub(null)}
          ref={setElement}
          role="group"
        >
          <defs>
            <radialGradient id="fit-hub-glow">
              <stop offset="0%" stopColor="#818cf8" stopOpacity="0.38" />
              <stop offset="100%" stopColor="#818cf8" stopOpacity="0" />
            </radialGradient>
          </defs>
          {layout && (
            <g transform={transform.toString()}>
              {layout.hubs.map((hub, index) => (
                <circle
                  className="fit-hub-glow"
                  cx={hub.x}
                  cy={hub.y}
                  fill="url(#fit-hub-glow)"
                  key={profiles[index].id}
                  r={HUB_RADIUS * 5}
                />
              ))}
              {dots.flatMap((dot) =>
                dot.profiles.map((index) => {
                  const active = isActive(dot) && (hoveredSkillId || activeHub === null || index === activeHub);
                  const focused = Boolean(hoveredSkillId) || activeHub !== null;
                  return (
                    <path
                      className={`fit-link${dot.profiles.length > 1 ? ' shared' : ''}${
                        focused ? (active ? ' active' : ' dimmed') : ''
                      }`}
                      d={linkPath(layout.hubs[index], dot)}
                      key={`${dot.id}:${profiles[index].id}`}
                      strokeWidth={0.5 + 5 * ((fitBySkillId.get(dot.id)?.[index].score ?? 0.25) - 0.2)}
                    />
                  );
                }),
              )}
              {dots.map((dot) => (
                <circle
                  className={`fit-dot${dot.profiles.length > 1 ? ' shared' : ''}${
                    dot.id === selectedSkillId ? ' selected' : ''
                  }${isActive(dot) ? '' : ' dimmed'}`}
                  cx={dot.x}
                  cy={dot.y}
                  key={dot.id}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelectSkill(dot.id);
                  }}
                  onPointerLeave={leave}
                  onPointerMove={(event) => hoverSkill(event, dot)}
                  r={dot.r}
                />
              ))}
              {markers &&
                dots.map((dot) => (
                  <g className={isActive(dot) ? undefined : 'dimmed'} key={dot.id}>
                    <SkillMarker r={3.4} status={markers.status(dot.id)} x={dot.x + dot.r * 0.75} y={dot.y - dot.r * 0.75} />
                  </g>
                ))}
              {layout.hubs.map((hub, index) => {
                const count = dots.filter((dot) => dot.profiles.includes(index)).length;
                const twin = twinOf(profiles, index);
                return (
                  <g
                    aria-label={`${profiles[index].id}: ${count} skills are a medium or strong fit`}
                    aria-pressed={pinnedHub === index}
                    className="fit-hub"
                    key={profiles[index].id}
                    onClick={(event) => {
                      event.stopPropagation();
                      togglePin(index);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' && event.key !== ' ') return;
                      event.preventDefault();
                      togglePin(index);
                    }}
                    onPointerLeave={leave}
                    onPointerMove={(event) => {
                      setHoveredHub(index);
                      setTooltip({
                        title: profiles[index].id,
                        detail: `${count} skills are a medium or strong fit${twin ? `. Same role as ${twin.id}` : ''}`,
                        note: pinnedHub === index ? 'Click to show every profile again' : 'Click to keep the focus here',
                        ...tooltipPosition(event),
                      });
                    }}
                    role="button"
                    tabIndex={0}
                    transform={`translate(${hub.x},${hub.y})`}
                  >
                    <circle className="fit-hub-disc" r={HUB_RADIUS} />
                    <text className="fit-hub-count" dy="0.35em" textAnchor="middle">
                      {count}
                    </text>
                    <text className="fit-hub-name" textAnchor="middle" y={-HUB_RADIUS - 9}>
                      {profiles[index].id}
                    </text>
                  </g>
                );
              })}
              {dots.map((dot) => {
                const corner = labels.get(dot.id);
                if (!corner) return null;
                return (
                  <text
                    className={`fit-dot-label${isActive(dot) ? '' : ' dimmed'}`}
                    key={dot.id}
                    style={{ fontSize: LABEL_SIZE / k, strokeWidth: 3 / k }}
                    x={corner.x / k}
                    y={(corner.y + LABEL_SIZE) / k}
                  >
                    {nameById.get(dot.id)}
                  </text>
                );
              })}
            </g>
          )}
        </svg>
        <div className="tree-controls">
          <button aria-label="Zoom in" onClick={() => zoomBy(1.4)} type="button">
            +
          </button>
          <button aria-label="Zoom out" onClick={() => zoomBy(1 / 1.4)} type="button">
            −
          </button>
          <button aria-label="Fit constellation to view" onClick={resetZoom} type="button">
            Fit
          </button>
        </div>
      </div>

      {unlinked.length > 0 && (
        <details className="unlinked-skills">
          <summary>
            {unlinked.length} skills are not drawn, because they are not a medium or strong fit for any profile
          </summary>
          <ul>
            {unlinked.map((skill) => (
              <li key={skill.id}>
                <button className="merge-skill" onClick={() => onSelectSkill(skill.id)} type="button">
                  {skill.name}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="muted">
        {selectedIsUnlinked && `${nameById.get(selectedSkillId ?? '')} is selected but not drawn here. `}
        Fit is based on matching words, not on what each profile has installed. A skill that is not drawn is not necessarily
        unneeded. Roles saved {new Date(roles.generatedAt).toLocaleDateString()}.
      </p>
      <FitTooltip tooltip={tooltip} />
    </div>
  );
}

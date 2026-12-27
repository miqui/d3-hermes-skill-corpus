import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SkillMarkers } from '../lib/skillStatus.mjs';
import type { ProfileFit, ProfileRole, ProfileRoles, SkillRecord } from '../types';

export type TooltipState = { title: string; detail: string; note: string; status?: string; x: number; y: number };

/** What the constellation and the lanes both need. Skills outside `visibleSkillIds` are hidden, not moved. */
export type ProfileDiagramProps = {
  skills: SkillRecord[];
  visibleSkillIds: Set<string>;
  roles: ProfileRoles | null; // null when there is no snapshot
  fitBySkillId: Map<string, ProfileFit[]> | null;
  markers: SkillMarkers | null; // null when switched off
  selectedSkillId: string | null;
  onSelectSkill: (skillId: string) => void;
};

const TOOLTIP_WIDTH = 260;
const TOOLTIP_HEIGHT = 150;

export const BAND_LABELS: Record<ProfileFit['band'], string> = {
  none: 'Little or no match',
  weak: 'Weak fit',
  medium: 'Medium fit',
  strong: 'Strong fit',
};

export const points = (fit: ProfileFit) => Math.round(fit.score * 100);

export const wordsNote = (fit: ProfileFit) =>
  fit.words.length > 0
    ? `Matching words: ${fit.words.slice(0, 6).join(', ')}`
    : 'The role description shares no words with this skill.';

/** An earlier profile with the same role text. The two always score the same, so all their skills look shared. */
export const twinOf = (profiles: ProfileRole[], index: number) =>
  profiles.slice(0, index).find((other) => other.description === profiles[index].description);

export function tooltipPosition(event: { clientX: number; clientY: number }) {
  return {
    x: Math.max(8, Math.min(event.clientX + 14, window.innerWidth - TOOLTIP_WIDTH - 8)),
    y: Math.min(event.clientY + 14, window.innerHeight - TOOLTIP_HEIGHT),
  };
}

/** On <body>, because the panel's backdrop-filter would offset fixed positions inside it. */
export function FitTooltip({ tooltip }: { tooltip: TooltipState | null }) {
  if (!tooltip) return null;
  return createPortal(
    <div className="fit-tooltip" style={{ left: tooltip.x, top: tooltip.y }}>
      <strong>{tooltip.title}</strong>
      {tooltip.detail}
      <span>{tooltip.note}</span>
      {tooltip.status && <span className="tooltip-status">{tooltip.status}</span>}
    </div>,
    document.body,
  );
}

export function MissingRoles() {
  return (
    <div className="tree-empty-state">
      <p>
        No profile role descriptions found. Run <code>npm run profiles:snapshot</code>, then reload the page.
      </p>
    </div>
  );
}

/** Pass `setElement` as the ref. Kept in state, because the element may only appear once the roles have loaded. */
export function useElementSize<T extends Element>() {
  const [element, setElement] = useState<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!element) return;
    const measure = () => {
      const { clientHeight: height, clientWidth: width } = element;
      setSize((current) => (current.width === width && current.height === height ? current : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return { element, setElement, ...size };
}

export const LABEL_SIZE = 11; // matches .fit-dot-label

let measuring: CanvasRenderingContext2D | null = null;
export function labelWidth(text: string) {
  measuring ??= document.createElement('canvas').getContext('2d');
  if (!measuring) return text.length * 6.5;
  measuring.font = `600 ${LABEL_SIZE}px ${getComputedStyle(document.documentElement).fontFamily}`;
  return measuring.measureText(text).width;
}

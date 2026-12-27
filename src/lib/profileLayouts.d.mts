import type { ProfileFit, SkillRecord } from '../types';

export type Point = { x: number; y: number };
export type Box = { x0: number; x1: number; y0: number; y1: number };
export type SkillDot = Point & {
  id: string;
  profiles: number[]; // indexes of the profiles it is a good fit for, best first
  r: number;
  score: number; // its best score
};
export type LabelDot = Point & { id: string; r: number; labelWidth: number }; // width 0: never named, only avoided

export const LINK_MINIMUM: number;
export function goodFits(fits: ProfileFit[]): number[];
export function dotRadius(score: number): number;
export function hubPositions(count: number, width: number, height: number): Point[];
export function layoutConstellation(
  skills: SkillRecord[],
  fitBySkillId: Map<string, ProfileFit[]>,
  profileCount: number,
  width: number,
  height: number,
  hubRadius: number,
): { hubs: Point[]; nodes: SkillDot[] };
export function swarmOffsets(xs: number[], radius: number, maxOffset: number): number[];
export function placeLabels(
  dots: LabelDot[],
  options: { bounds: Box; limit: number; height: number; obstacles?: Box[] },
): Map<string, Point>;

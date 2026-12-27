export type Arc = { x0: number; x1: number; r0: number; r1: number }; // angles in radians, radii in chart units
export type PlacedName = { text: string; along: boolean; angle: number; r: number };

export type View = { x0: number; x1: number; y0: number; y1: number }; // the visible box, in chart units

type PartitionNode = { x0: number; x1: number; depth: number; children?: unknown[] };
type PathNode<Self> = { data: { id: string }; children?: Self[] };

export const MAX_LEVELS: number;
export const LINE_HEIGHT: number;
export const MARKER_ROOM: number;
export function ringEdges(height: number, outer: number): number[];
export function focusArc(node: PartitionNode, focus: PartitionNode, edges: number[]): Arc;
export function arcShown(arc: Arc): boolean;
export function arcMiddle(arc: Arc): number;
export function fitText(text: string, room: number, measure: (text: string) => number): string | null;
export function visibleReach(angle: number, view: View): { near: number; far: number } | null;
export function visiblePart(arc: Arc, k: number, view: View): { r0: number; r1: number } | null;
export function placeName(
  arc: Arc,
  name: string,
  options: { k: number; isSkill: boolean; measure: (text: string) => number; view: View },
): PlacedName | null;
export function maxZoom(skillCount: number, outer: number): number;
export function resolvePath<Node extends PathNode<Node>>(root: Node, ids: string[]): Node[];

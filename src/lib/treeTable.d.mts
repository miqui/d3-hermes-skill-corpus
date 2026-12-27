import type { CorpusNode, ProfileSkills } from '../types';
import type { SkillStatus } from './skillStatus.mjs';

type Profile = ProfileSkills['profiles'][number];

export type TableCell = {
  status: SkillStatus | null; // null for a folder
  installed: number; // skills, so 0 or 1 for a skill itself
  used: number;
  unused: number; // had a fair chance and was never used
  uses: number;
  lastUsed: string; // YYYY-MM-DD, or empty
};

export type TableEntry = {
  node: CorpusNode;
  depth: number;
  children: TableEntry[];
  counts: Record<SkillStatus, number>;
  cells: TableCell[]; // one per profile
  skills: number;
  uses: number;
  lastUsed: string;
};

export type TableRow = TableEntry & {
  open: boolean;
  listed: number; // skills that pass the filter
};

export type TableSort = 'name' | 'uses' | 'lastUsed' | number; // a number is the index of a profile

export function tallyTree(node: CorpusNode, profiles: Profile[], depth?: number): TableEntry;
export function listRows(
  top: TableEntry,
  options: { expandedIds: Set<string>; show: SkillStatus | null; sort: TableSort },
): TableRow[];
export function folderText(cell: TableCell): string;
export function profileNote(profile: Profile, top: TableCell): string;

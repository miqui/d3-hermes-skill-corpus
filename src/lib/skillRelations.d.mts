import type { SkillLink, SkillOverlap, SkillRecord } from '../types';

export const OVERLAP_THRESHOLD: number;
export function findOverlaps(skills: SkillRecord[], threshold?: number): SkillOverlap[];
export function buildRelatedLinks(skills: SkillRecord[]): SkillLink[];

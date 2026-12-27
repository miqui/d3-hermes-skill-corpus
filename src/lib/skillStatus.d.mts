import type { ProfileSkills } from '../types';

export type SkillStatus = 'used' | 'unused' | 'untried' | 'disabled' | 'absent';

/** Pass a profile id to ask about that profile only. Outside the chosen scope it is 'absent', with no text. */
export type SkillMarkers = {
  scope: string;
  status(skillId: string, profileId?: string): SkillStatus;
  describe(skillId: string, profileId?: string): string;
  count(skillIds: Iterable<string>, profileId?: string): Record<SkillStatus, number>;
  summarize(skillIds: Iterable<string>, profileId?: string): string;
};

export const ALL_PROFILES: string;
export const FAIR_CHANCE: number;
export const STATUSES: SkillStatus[];
export function usableProfileSkills(value: unknown): ProfileSkills | null;
export function statusIn(profile: ProfileSkills['profiles'][number], skillId: string): SkillStatus;
export function createMarkers(snapshot: ProfileSkills, scope: string): SkillMarkers;
export function markerPath(status: SkillStatus): string;

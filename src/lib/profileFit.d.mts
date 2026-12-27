import type { ProfileFit, ProfileRole, ProfileRoles, SkillRecord } from '../types';

export function usableProfileRoles(value: unknown): ProfileRoles | null;
export function inScopeText(description: string): string;
export function fitBand(score: number): ProfileFit['band'];
export function scoreProfileFit(skills: SkillRecord[], profiles: ProfileRole[]): Map<string, ProfileFit[]>;

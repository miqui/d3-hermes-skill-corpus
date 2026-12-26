import type { ProfileFit, ProfileRole, SkillRecord } from '../types';

export function inScopeText(description: string): string;
export function fitBand(score: number): ProfileFit['band'];
export function scoreProfileFit(skills: SkillRecord[], profiles: ProfileRole[]): Map<string, ProfileFit[]>;

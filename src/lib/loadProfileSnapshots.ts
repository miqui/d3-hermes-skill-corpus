import { usableProfileRoles } from './profileFit.mjs';
import { usableProfileSkills } from './skillStatus.mjs';

/** The snapshots are optional: null when one is missing (the server may answer with index.html) or unusable. */
async function loadSnapshot<T>(file: string, usable: (value: unknown) => T | null): Promise<T | null> {
  try {
    const response = await fetch(`/data/${file}`);
    if (!response.ok) return null;
    return usable(await response.json());
  } catch {
    return null;
  }
}

export const loadProfileRoles = () => loadSnapshot('profile-roles.json', usableProfileRoles);
export const loadProfileSkills = () => loadSnapshot('profile-skills.json', usableProfileSkills);

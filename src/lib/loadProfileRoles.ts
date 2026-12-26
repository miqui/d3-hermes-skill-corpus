import type { ProfileRoles } from '../types';

/** The snapshot is optional: null when it is missing (the server may answer with index.html) or unusable. */
export async function loadProfileRoles(): Promise<ProfileRoles | null> {
  try {
    const response = await fetch('/data/profile-roles.json');
    if (!response.ok) return null;
    const roles = (await response.json()) as ProfileRoles;
    return Array.isArray(roles?.profiles) && roles.profiles.length > 0 ? roles : null;
  } catch {
    return null;
  }
}

import type { ProfileRoles } from '../types';
import { usableProfileRoles } from './profileFit.mjs';

/** The snapshot is optional: null when it is missing (the server may answer with index.html) or unusable. */
export async function loadProfileRoles(): Promise<ProfileRoles | null> {
  try {
    const response = await fetch('/data/profile-roles.json');
    if (!response.ok) return null;
    return usableProfileRoles(await response.json());
  } catch {
    return null;
  }
}

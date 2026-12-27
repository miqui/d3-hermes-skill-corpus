// Whether each skill is installed, disabled or used in the Hermes profiles, from the profile-skills snapshot.
// Plain JS (typed by skillStatus.d.mts) so `node --test` can import it directly.

export const ALL_PROFILES = '*';

// An installed skill only counts as unused once this many other skills have been used in its profile since it was
// added. Below that, no recorded use says something about the profile, not about the skill. A small profile needs
// only half of its other skills, because it may never reach the full number.
export const FAIR_CHANCE = 10;
const fairChance = (profile) => Math.min(FAIR_CHANCE, Math.ceil((profile.installed - 1) / 2));

// Over several profiles, the first of these that applies to any of them wins.
export const STATUSES = ['used', 'unused', 'untried', 'disabled', 'absent'];

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The snapshot can be edited by hand, so one bad entry rejects it here instead of breaking every view. */
export function usableProfileSkills(value) {
  const profiles = value?.profiles;
  const usable =
    Array.isArray(profiles) &&
    profiles.length > 0 &&
    profiles.every(
      (profile) =>
        profile?.id && typeof profile.id === 'string' && isObject(profile.skills) && Object.values(profile.skills).every(isObject),
    );
  return usable ? value : null;
}

/** `disabled` wins over past use: the profile can no longer load the skill. */
export function statusIn(profile, skillId) {
  const entry = Object.hasOwn(profile.skills, skillId) ? profile.skills[skillId] : null;
  if (!entry) return 'absent';
  if (entry.disabled) return 'disabled';
  if (entry.uses > 0) return 'used';
  return entry.othersUsedSince >= fairChance(profile) ? 'unused' : 'untried';
}

const times = (count) => (count === 1 ? 'once' : `${count} times`);

function describeIn(profile, skillId) {
  const status = statusIn(profile, skillId);
  if (status === 'absent') return `Not installed in ${profile.id}`;
  const { lastUsed, uses } = profile.skills[skillId];
  const lastOn = lastUsed ? `, last on ${lastUsed}` : '';
  if (status === 'disabled') return `Disabled in ${profile.id}${uses > 0 ? `, used ${times(uses)} before${lastOn}` : ''}`;
  if (status === 'unused') return `Installed in ${profile.id}, no recorded use`;
  if (status === 'untried') {
    const others = profile.skills[skillId].othersUsedSince || 'no';
    return `Installed in ${profile.id}, too early to judge: ${others} other skill${others === 1 ? '' : 's'} used since`;
  }
  return `Used ${times(uses)} in ${profile.id}${lastOn}`;
}

/**
 * The markers for one profile, or for all of them together. Over all profiles a skill counts as used when any
 * profile used it, as unused when a well-used profile has it but never used it, as untried when no profile
 * that has it has given it a fair chance, and as disabled only when it is disabled everywhere it is installed.
 */
export function createMarkers(snapshot, scope) {
  const profiles = snapshot.profiles.filter((profile) => scope === ALL_PROFILES || profile.id === scope);
  // Views that draw every profile ask about one at a time; outside the scope there is nothing to mark.
  const within = (profileId) => (profileId === undefined ? profiles : profiles.filter((profile) => profile.id === profileId));

  const status = (skillId, profileId) => {
    const found = new Set(within(profileId).map((profile) => statusIn(profile, skillId)));
    return STATUSES.find((candidate) => found.has(candidate)) ?? 'absent';
  };
  const describe = (skillId, profileId) => {
    const chosen = within(profileId);
    if (chosen.length === 0) return '';
    if (chosen.length === 1) return describeIn(chosen[0], skillId);
    const parts = [
      ['Used in', 'used'],
      ['Installed, no recorded use in', 'unused'],
      ['Installed, too early to judge in', 'untried'],
      ['Disabled in', 'disabled'],
    ].flatMap(([label, wanted]) => {
      const ids = chosen.filter((profile) => statusIn(profile, skillId) === wanted).map(({ id }) => id);
      return ids.length > 0 ? [`${label} ${ids.join(', ')}`] : [];
    });
    return parts.join('. ') || 'Not installed in any profile';
  };
  const count = (skillIds, profileId) => {
    const counts = { used: 0, unused: 0, untried: 0, disabled: 0, absent: 0 };
    for (const skillId of skillIds) counts[status(skillId, profileId)] += 1;
    return counts;
  };
  /** For a group of skills, e.g. "5 used, 8 never used, 4 not installed". */
  const summarize = (skillIds, profileId) => {
    if (within(profileId).length === 0) return '';
    const counts = count(skillIds, profileId);
    const parts = [
      [counts.used, 'used'],
      [counts.unused, 'never used'],
      [counts.untried, 'too early to judge'],
      [counts.disabled, 'disabled'],
      [counts.absent, 'not installed'],
    ];
    return parts.flatMap(([total, label]) => (total > 0 ? [`${total} ${label}`] : [])).join(', ');
  };

  return { scope, status, describe, count, summarize };
}

const CIRCLE = 'M-1,0A1,1 0 1,1 1,0A1,1 0 1,1 -1,0Z';
const SQUARE = 'M-0.85,-0.85H0.85V0.85H-0.85Z';
const CROSS = 'M-0.65,-0.65L0.65,0.65M0.65,-0.65L-0.65,0.65';

/** An outline of radius 1. The shapes differ as well as the colours: disc, ring, square, crossed ring, nothing. */
export function markerPath(status) {
  if (status === 'absent') return '';
  if (status === 'untried') return SQUARE;
  return status === 'disabled' ? CIRCLE + CROSS : CIRCLE;
}

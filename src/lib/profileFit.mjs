// How well each skill matches the role description of each Hermes profile.
// A word-overlap heuristic: it suggests skills to look at, it does not know what a profile has installed.
// Plain JS (typed by profileFit.d.mts) so `node --test` can import it directly.

const NAME_WEIGHT = 3;
const CATEGORY_WEIGHT = 2;
const TAG_WEIGHT = 2;
const DESCRIPTION_WEIGHT = 1;

const BANDS = [
  ['strong', 0.4],
  ['medium', 0.25],
  ['weak', 0.1],
];

// Two-letter words are noise ("to", "or") apart from these.
const SHORT_WORDS = new Set(['ai', 'cd', 'ci', 'go', 'ml', 'qa', 'ui', 'ux']);
const STOP_WORDS = new Set(
  (
    'the and for with use when are this that from any your you using skill user via not into ' +
    'all across own can work worker need new based how set change relevant appropriate ' +
    'explicit explicitly unless supplied specialist senior primary independent involving handle clear'
  ).split(' '),
);

/** The snapshot can be edited by hand, so one bad entry rejects it here instead of breaking every view. */
export function usableProfileRoles(value) {
  const profiles = value?.profiles;
  const usable =
    Array.isArray(profiles) &&
    profiles.length > 0 &&
    profiles.every((profile) => profile?.id && typeof profile.id === 'string' && typeof profile.description === 'string');
  return usable ? value : null;
}

/** Drops the parts of a role that say what to leave to others, or how to report back. */
export function inScopeText(description) {
  return String(description ?? '')
    .replace(/\s+/g, ' ')
    .split(/[;:]\s|\.(?:\s|$)/)
    .filter((clause) => !/^\s*(?:and\s+)?(?:do not|don't|never|avoid|send|route|delegate|hand back)\b/i.test(clause))
    .map((clause) => clause.replace(/\bwithout\b.*$/i, ''))
    .join('. ');
}

/** Folds simple endings so "deployments", "deployment" and "deploying" count as one word. */
function stem(word) {
  let result = word;
  if (result.length > 4 && result.endsWith('ies')) result = `${result.slice(0, -3)}y`;
  else if (result.length > 3 && /[^sui]s$/.test(result)) result = result.slice(0, -1);
  if (result.length > 6 && result.endsWith('ing')) result = result.slice(0, -3);
  if (result.length > 6 && result.endsWith('ment')) result = result.slice(0, -4);
  if (result.length > 5 && result.endsWith('e')) result = result.slice(0, -1);
  return result;
}

const wordsOf = (text) =>
  (String(text ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
    (word) => (word.length > 2 || SHORT_WORDS.has(word)) && !STOP_WORDS.has(word) && !STOP_WORDS.has(stem(word)),
  );

function skillCounts(skill) {
  const counts = new Map();
  const add = (text, weight) => {
    for (const word of wordsOf(text)) counts.set(stem(word), (counts.get(stem(word)) ?? 0) + weight);
  };
  add(skill.name, NAME_WEIGHT);
  add((skill.categoryPath ?? []).join(' '), CATEGORY_WEIGHT);
  add((skill.tags ?? []).join(' '), TAG_WEIGHT);
  add(skill.description, DESCRIPTION_WEIGHT);
  return counts;
}

export function fitBand(score) {
  return BANDS.find(([, minimum]) => score >= minimum)?.[0] ?? 'none';
}

/**
 * For each skill id, one entry per profile (same order as `profiles`). The score (0 to 1) is the share of
 * the skill's own wording, weighted towards distinctive words, that the role description also uses.
 */
export function scoreProfileFit(skills, profiles) {
  const counts = skills.map(skillCounts);
  const documentFrequency = new Map();
  counts.forEach((entry) => {
    for (const token of entry.keys()) documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
  });

  // Stem -> the word as the role spells it, so matches can be shown to people.
  const roles = profiles.map(
    (profile) => new Map(wordsOf(inScopeText(profile.description)).map((word) => [stem(word), word])),
  );

  return new Map(
    skills.map((skill, index) => {
      const weights = [...counts[index]].map(([token, count]) => {
        // Smoothed so a token shared by every skill still counts a little.
        const idf = Math.log((skills.length + 1) / documentFrequency.get(token));
        return [token, ((1 + Math.log(count)) * idf) ** 2];
      });
      const total = weights.reduce((sum, [, weight]) => sum + weight, 0) || 1;

      const fits = roles.map((role) => {
        const matches = weights.filter(([token]) => role.has(token)).sort((a, b) => b[1] - a[1]);
        const score = Math.sqrt(matches.reduce((sum, [, weight]) => sum + weight, 0) / total);
        return { score, band: fitBand(score), words: matches.map(([token]) => role.get(token)) };
      });
      return [skill.id, fits];
    }),
  );
}

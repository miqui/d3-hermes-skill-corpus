// Relations between skills that the folder tree does not show.
// Plain JS (typed by skillRelations.d.mts) so `node --test` can import it directly.

export const OVERLAP_THRESHOLD = 0.5;

const SHINGLE_SIZE = 5;
const NAME_WEIGHT = 3;
const TAG_WEIGHT = 2;
const DESCRIPTION_WEIGHT = 1;

const STOP_WORDS = new Set(
  ('the and for with use when are this that from any your you using skill user via not into').split(' '),
);

function metadataCounts(skill) {
  const counts = new Map();
  const add = (text, weight) => {
    for (const token of String(text ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      if (token.length < 3 || STOP_WORDS.has(token)) continue;
      counts.set(token, (counts.get(token) ?? 0) + weight);
    }
  };
  add(skill.name, NAME_WEIGHT);
  add((skill.tags ?? []).join(' '), TAG_WEIGHT);
  add(skill.description, DESCRIPTION_WEIGHT);
  return counts;
}

/** Unit-length TF-IDF vectors over name, tags and description. */
function metadataVectors(skills) {
  const counts = skills.map(metadataCounts);
  const documentFrequency = new Map();
  counts.forEach((entry) => {
    for (const token of entry.keys()) documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
  });

  return counts.map((entry) => {
    const vector = new Map();
    let sumOfSquares = 0;
    for (const [token, count] of entry) {
      // Smoothed so a token shared by every skill still counts a little (matters for tiny corpora).
      const idf = Math.log((skills.length + 1) / documentFrequency.get(token));
      const weight = (1 + Math.log(count)) * idf;
      vector.set(token, weight);
      sumOfSquares += weight * weight;
    }
    const length = Math.sqrt(sumOfSquares) || 1;
    for (const [token, weight] of vector) vector.set(token, weight / length);
    return vector;
  });
}

function cosine(a, b) {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let total = 0;
  for (const [token, weight] of small) total += weight * (large.get(token) ?? 0);
  return Math.min(1, total);
}

/** Sets of word 5-grams, as integer ids shared across all skills. */
function bodyShingles(skills) {
  const ids = new Map();
  return skills.map((skill) => {
    const words = String(skill.bodyMarkdown ?? '').toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
    const shingles = new Set();
    for (let index = 0; index + SHINGLE_SIZE <= words.length; index += 1) {
      const key = words.slice(index, index + SHINGLE_SIZE).join(' ');
      let id = ids.get(key);
      if (id === undefined) {
        id = ids.size;
        ids.set(key, id);
      }
      shingles.add(id);
    }
    return shingles;
  });
}

function jaccard(a, b) {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  if (!small.size) return 0;
  let shared = 0;
  for (const id of small) if (large.has(id)) shared += 1;
  return shared / (a.size + b.size - shared);
}

export function findOverlaps(skills, threshold = OVERLAP_THRESHOLD) {
  const vectors = metadataVectors(skills);
  const shingles = bodyShingles(skills);
  const overlaps = [];

  for (let i = 0; i < skills.length; i += 1) {
    for (let j = i + 1; j < skills.length; j += 1) {
      const metadataScore = cosine(vectors[i], vectors[j]);
      // Jaccard cannot exceed the size ratio, so skip pairs that could not reach the threshold.
      const [small, large] = [shingles[i].size, shingles[j].size].sort((x, y) => x - y);
      if (metadataScore < threshold && small < threshold * large) continue;

      const bodyScore = jaccard(shingles[i], shingles[j]);
      const score = Math.max(metadataScore, bodyScore);
      if (score < threshold) continue;

      const [a, b] = [skills[i].id, skills[j].id];
      const nested = a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
      overlaps.push({
        source: a,
        target: b,
        metadataScore,
        bodyScore,
        score,
        reason: nested ? 'nested' : bodyScore >= threshold ? 'text' : 'metadata',
      });
    }
  }

  return overlaps.sort((x, y) => y.score - x.score || x.source.localeCompare(y.source));
}

/** Declared `related_skills` as undirected links, one per pair of skills. */
export function buildRelatedLinks(skills) {
  const known = new Set(skills.map((skill) => skill.id));
  const links = new Map();
  for (const skill of skills) {
    if (!Array.isArray(skill.relatedSkillIds)) continue; // optional, and not checked by the corpus validator
    for (const relatedId of skill.relatedSkillIds) {
      if (!relatedId || relatedId === skill.id || !known.has(relatedId)) continue;
      const [source, target] = [skill.id, relatedId].sort();
      links.set(`${source}\n${target}`, { source, target });
    }
  }
  return [...links.values()];
}

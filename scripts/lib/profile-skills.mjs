// Reads which corpus skills each Hermes profile has installed, disabled and used. Read-only.
// Follows Hermes's own rules (agent/skill_utils.py, tools/skill_usage.py). Skills that are not in the corpus are
// only counted, so their names never reach the snapshot.

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';

const EXCLUDED_DIRS = new Set([
  '.git', '.github', '.hub', '.archive', '.curator_backups', '.locks', '.hermes-dist', '.venv', 'venv',
  'node_modules', 'site-packages', '__pycache__', '.tox', '.nox', '.pytest_cache', '.mypy_cache', '.ruff_cache',
]);
const SUPPORT_DIRS = new Set(['references', 'templates', 'assets', 'scripts']); // inside a skill, not skills themselves
const ALWAYS_ENABLED = new Set(['hermes-agent']);

const missing = (error) => error.code === 'ENOENT' || error.code === 'ENOTDIR';

async function readOptional(file, parse) {
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
  try {
    return parse(text);
  } catch (error) {
    throw new Error(`Could not parse ${file}: ${error.message}`);
  }
}

/** Folders with a SKILL.md, relative to `root`. Follows links, but never back into a folder it came from. */
async function findSkillDirs(root, dir = root, ancestors = []) {
  let entries;
  let real;
  try {
    real = await fs.realpath(dir);
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
  if (ancestors.includes(real)) return [];

  const isSkill = entries.some((entry) => entry.name === 'SKILL.md');
  const children = entries
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .filter(({ name }) => !EXCLUDED_DIRS.has(name) && !(isSkill && SUPPORT_DIRS.has(name)))
    .map(({ name }) => findSkillDirs(root, path.join(dir, name), [...ancestors, real]));
  const nested = (await Promise.all(children)).flat();
  return isSkill && dir !== root ? [path.relative(root, dir).split(path.sep).join('/'), ...nested] : nested;
}

async function readSkill(dir) {
  const file = path.join(dir, 'SKILL.md');
  const [text, { birthtimeMs }] = await Promise.all([fs.readFile(file, 'utf8'), fs.stat(file)]);
  return { name: skillName(text.replace(/^\uFEFF/, ''), path.basename(dir)), addedMs: birthtimeMs };
}

function skillName(text, folderName) {
  const block = /^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/.exec(text)?.[1] ?? '';
  try {
    const name = YAML.parse(block)?.name;
    if (typeof name === 'string' && name.trim()) return name.trim();
  } catch {
    const name = /^name:\s*(.+)$/m.exec(block)?.[1]; // Hermes also falls back to reading line by line
    if (name) return name.trim();
  }
  return folderName;
}

const stringList = (value) =>
  (Array.isArray(value) ? value : typeof value === 'string' ? [value] : []).map((item) => String(item).trim()).filter(Boolean);

async function readProfile(id, dir) {
  const config = (await readOptional(path.join(dir, 'config.yaml'), YAML.parse))?.skills ?? {};
  // `platform_disabled` is left out: it hides a skill on one chat platform, not in the profile.
  const disabled = new Set(stringList(config.disabled));
  const roots = [
    path.join(dir, 'skills'),
    ...stringList(config.external_dirs).map((root) => path.resolve(dir, root.replace(/^~(?=\/|$)/, os.homedir()))),
  ];

  const installed = [];
  for (const root of roots) {
    const found = await findSkillDirs(root);
    const files = await Promise.all(found.map((relative) => readSkill(path.join(root, relative))));
    found.forEach((relative, index) => {
      const { addedMs, name } = files[index];
      const off = !ALWAYS_ENABLED.has(name) && (disabled.has(name) || disabled.has(relative));
      installed.push({ path: relative, name, addedMs, disabled: off });
    });
  }

  const usage = (await readOptional(path.join(dir, 'skills', '.usage.json'), JSON.parse)) ?? {};
  const uses = new Map(
    Object.entries(usage)
      .filter(([, record]) => record?.use_count > 0)
      .map(([name, record]) => [name, { count: record.use_count, last: String(record.last_used_at ?? ''), created: record.created_at ?? '' }]),
  );
  const { birthtimeMs } = await fs.stat(dir);
  return { id, installed, uses, folderMs: birthtimeMs };
}

/**
 * Finds each profile in the previous snapshot. Its name is not enough: another Hermes folder can have a profile of
 * that name, and a profile can be deleted and cloned again. Restoring a backup gives every profile a new folder, so
 * then it is still the same profile if it has a record the snapshot knows. `bornMs` stays the age of its first folder.
 */
function recognizeProfiles(profiles, previous) {
  const savedOf = ({ id }) => previous.find((saved) => saved.id === id);
  const sameFolder = (profile) => profile.folderMs > 0 && savedOf(profile)?.folderMs === profile.folderMs;
  const allMoved = !profiles.some(sameFolder);
  profiles.forEach((profile) => {
    const saved = savedOf(profile);
    const hasKnownRecord = () => [...profile.uses.values()].some(({ created }) => saved?.copiedUses?.[created] !== undefined);
    profile.saved = sameFolder(profile) || (allMoved && hasKnownRecord()) ? saved : null;
    profile.bornMs = profile.saved?.bornMs ?? profile.folderMs;
  });
}

const isSameRecord = (a, b) => a.last && a.last === b.last && a.count === b.count;
// A copied record keeps its creation date: Hermes only changes the date of a record without uses. Two profiles that
// used a skill on their own have different ones.
const haveSameOrigin = (a, b) => (a.created && a.created === b.created) || isSameRecord(a, b);

/**
 * How many of a skill's recorded uses came with a cloned profile. Hermes copies the usage file as it is and then
 * keeps counting, in both profiles. `older` holds the records of that skill in the profiles created before this one,
 * `unordered` those in profiles that may be older or younger. `savedCount` comes from an earlier snapshot.
 */
function copiedCount(use, bornMs, { older, unordered, savedCount }) {
  if ([...older, ...unordered].some((other) => isSameRecord(other, use))) return use.count;
  if (savedCount <= use.count) return savedCount;

  const most = (records) => Math.min(use.count, Math.max(0, ...records.map(({ count }) => count)));
  // Either profile can be the clone, so only the uses that no other profile can account for are certainly its own.
  const shared = most(unordered.filter((other) => haveSameOrigin(other, use)));

  const beforeBirth = (record) => Date.parse(record.last) < bornMs;
  const sources = older.filter((source) => haveSameOrigin(source, use));
  if (sources.length === 0) return shared;
  // Nothing new since the copy. The date of the last use is not enough: a profile's own history can be older than
  // its folder.
  if (beforeBirth(use) && sources.some((source) => source.count >= use.count)) return use.count;
  // Used since. The source's own count is exact, unless it moved on too: then count only what cannot be a copy.
  const copied = sources.every(beforeBirth) ? most(sources) : Math.max(0, most(sources) - 1);
  return Math.max(shared, copied);
}

/** The copied uses according to the last snapshot, or NaN if it cannot tell: that is never <= a count. */
function savedCount({ saved }, use, recordsNotCovered) {
  if (!saved || !use.created) return NaN;
  // Not in the snapshot: the skill had no uses yet, so none were copied.
  const count = saved.copiedUses?.[use.created] ?? 0;
  // But none could be found either if the original was not in that snapshot.
  return count === 0 && recordsNotCovered.some((other) => haveSameOrigin(other, use)) ? NaN : count;
}

/** Exported for the tests: a folder without a creation date cannot be made on every computer. */
export function dropCopiedUses(profiles, previous) {
  recognizeProfiles(profiles, previous);
  // Not every file system records when a folder was created. The order of the list says nothing about age.
  const isOrdered = (a, b) => a.bornMs > 0 && b.bornMs > 0 && a.bornMs !== b.bornMs;
  const covered = new Set(previous.map(({ id }) => id));
  const results = profiles.map((profile) => {
    const others = profiles.filter((other) => other !== profile);
    const older = others.filter((other) => isOrdered(other, profile) && other.bornMs < profile.bornMs);
    const unordered = others.filter((other) => !isOrdered(other, profile));
    const own = new Map();
    const copiedUses = {}; // by creation date, because the names of skills outside the corpus must not be saved
    for (const [name, use] of profile.uses) {
      const recordsIn = (list) => list.flatMap(({ uses }) => uses.get(name) ?? []);
      const count = copiedCount(use, profile.bornMs, {
        older: recordsIn(older),
        unordered: recordsIn(unordered),
        savedCount: savedCount(profile, use, recordsIn(others.filter(({ id }) => !covered.has(id)))),
      });
      if (use.created) copiedUses[use.created] = count;
      if (use.count > count) own.set(name, { ...use, count: use.count - count });
    }
    return { own, copiedUses };
  });

  profiles.forEach((profile, index) => {
    const { own, copiedUses } = results[index];
    profile.history = own.size > 0 ? 'recorded' : profile.uses.size > 0 ? 'copied' : 'none';
    profile.uses = own;
    profile.copiedUses = copiedUses;
    // Over every skill, in the corpus or not.
    profile.totalUses = [...own.values()].reduce((sum, use) => sum + use.count, 0);
    profile.lastUsed = [...own.values()].map(({ last }) => last).sort().at(-1) ?? '';
  });
}

/** Installed skill -> corpus ids: the same path when there is one, otherwise every corpus skill with that name. */
function corpusMatcher(corpusSkills) {
  const ids = new Set(corpusSkills.map((skill) => skill.id));
  const idsByName = new Map();
  corpusSkills.forEach(({ id, name }) => idsByName.set(name, [...(idsByName.get(name) ?? []), id]));
  return (skill) => (ids.has(skill.path) ? [skill.path] : idsByName.get(skill.name) ?? []);
}

/** A usage record is filed under the skill's name, or else its folder name. */
const recordOf = (records, skill) => records.get(skill.name) ?? records.get(path.posix.basename(skill.path));

/** `previous` is the last snapshot's list of profiles: it remembers how many uses each clone started with. */
export async function readProfileSkills(hermesHome, profileIds, corpusSkills, previous = []) {
  const profiles = await Promise.all(
    profileIds.map((id) => readProfile(id, id === 'default' ? hermesHome : path.join(hermesHome, 'profiles', id))),
  );
  const match = corpusMatcher(corpusSkills);
  dropCopiedUses(profiles, previous);

  return profiles.map(({ bornMs, copiedUses, folderMs, history, id, installed, lastUsed, totalUses, uses }) => {
    const skills = {};
    const lastUses = [...uses.values()].map(({ last }) => Date.parse(last));
    let outsideCorpus = 0;
    installed.forEach((skill) => {
      const matches = match(skill);
      if (matches.length === 0) outsideCorpus += 1;
      const use = recordOf(uses, skill);
      matches.forEach((skillId) => {
        if (skills[skillId]) return; // the first folder wins, as in Hermes
        skills[skillId] = {
          ...(skill.disabled && { disabled: true }),
          // How much of a chance it had: the other skills used since it was added, or replaced by an update.
          // Not every file system records when a file was created: then nothing can be judged.
          ...(!use && { othersUsedSince: skill.addedMs > 0 ? lastUses.filter((time) => time > skill.addedMs).length : 0 }),
          ...(use && { uses: use.count, lastUsed: use.last.slice(0, 10) }),
        };
      });
    });
    return {
      id, history, totalUses, lastUsed: lastUsed.slice(0, 10), installed: installed.length, outsideCorpus,
      folderMs, bornMs, copiedUses, skills,
    };
  });
}

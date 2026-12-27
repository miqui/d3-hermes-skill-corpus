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
  return { id, installed, uses, birthtimeMs };
}

/**
 * How many of a skill's recorded uses came with a cloned profile. Hermes copies the usage file as it is and then
 * keeps counting, in both profiles. `older` holds the records of that skill in the profiles created before this one.
 */
function copiedCount(use, birthtimeMs, older, countedBefore) {
  const beforeBirth = (record) => Date.parse(record.last) < birthtimeMs;
  // A copied record keeps its creation date. Two profiles that used a skill on their own have different ones.
  const sources = older.filter((source) => use.created && source.created === use.created);
  // Nothing new since the copy: last used before this profile existed, or still the same record. The date of the
  // last use is not enough: a profile's own history can be older than its folder.
  const untouched =
    sources.some((source) => beforeBirth(use) && source.count >= use.count) ||
    older.some((source) => use.last && source.last === use.last && source.count === use.count);
  if (untouched) return use.count;
  // Used since. The count from an earlier snapshot is exact; the source's own count is too, unless it moved on.
  if (countedBefore <= use.count) return countedBefore;
  if (sources.length === 0) return 0;
  const most = Math.max(...sources.map((source) => source.count));
  if (sources.every(beforeBirth)) return Math.min(most, use.count);
  return Math.max(0, Math.min(most, use.count) - 1); // both moved on: count only the uses that cannot be copies
}

function dropCopiedUses(profiles, countedBefore) {
  const older = [];
  [...profiles]
    .sort((a, b) => a.birthtimeMs - b.birthtimeMs)
    .forEach((profile) => {
      const recorded = profile.uses;
      const own = new Map();
      profile.copied = new Map();
      for (const [name, use] of recorded) {
        const sources = older.flatMap((uses) => uses.get(name) ?? []);
        const copied = copiedCount(use, profile.birthtimeMs, sources, countedBefore(profile, name));
        if (copied > 0) profile.copied.set(name, copied);
        if (use.count > copied) own.set(name, { ...use, count: use.count - copied });
      }
      older.push(recorded);
      profile.uses = own;
      profile.history = own.size > 0 ? 'recorded' : recorded.size > 0 ? 'copied' : 'none';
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
  dropCopiedUses(profiles, (profile, name) => {
    const known = previous.find(({ id }) => id === profile.id)?.skills ?? {};
    const ids = profile.installed
      .filter((skill) => skill.name === name || path.posix.basename(skill.path) === name)
      .flatMap(match);
    return ids.map((id) => known[id]?.copied).find((count) => count >= 0) ?? NaN; // NaN compares as "not known"
  });

  return profiles.map(({ copied, history, id, installed, lastUsed, totalUses, uses }) => {
    const skills = {};
    const lastUses = [...uses.values()].map(({ last }) => Date.parse(last));
    let outsideCorpus = 0;
    installed.forEach((skill) => {
      const matches = match(skill);
      if (matches.length === 0) outsideCorpus += 1;
      const use = recordOf(uses, skill);
      const copiedUses = recordOf(copied, skill);
      matches.forEach((skillId) => {
        if (skills[skillId]) return; // the first folder wins, as in Hermes
        skills[skillId] = {
          ...(skill.disabled && { disabled: true }),
          // How much of a chance it had: the other skills used since it was added, or replaced by an update.
          // Not every file system records when a file was created: then nothing can be judged.
          ...(!use && { othersUsedSince: skill.addedMs > 0 ? lastUses.filter((time) => time > skill.addedMs).length : 0 }),
          ...(use && { uses: use.count, lastUsed: use.last.slice(0, 10) }),
          ...(copiedUses && { copied: copiedUses }),
        };
      });
    });
    return { id, history, totalUses, lastUsed: lastUsed.slice(0, 10), installed: installed.length, outsideCorpus, skills };
  });
}

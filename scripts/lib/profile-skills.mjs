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
      .map(([name, record]) => [name, { count: record.use_count, last: String(record.last_used_at ?? '') }]),
  );
  const { birthtimeMs } = await fs.stat(dir);
  return { id, installed, uses, birthtimeMs };
}

/**
 * Cloning a profile copies its usage file too. A record with the same count and the same last use, to the
 * microsecond, as one in an older profile is that profile's history, so it is dropped here.
 */
function dropCopiedUses(profiles) {
  const seen = new Set();
  [...profiles]
    .sort((a, b) => a.birthtimeMs - b.birthtimeMs)
    .forEach((profile) => {
      const own = [];
      for (const [name, use] of profile.uses) {
        const key = JSON.stringify([name, use.count, use.last]);
        if (use.last && seen.has(key)) continue;
        seen.add(key);
        own.push([name, use]);
      }
      profile.history = own.length > 0 ? 'recorded' : profile.uses.size > 0 ? 'copied' : 'none';
      profile.uses = new Map(own);
      // Over every skill, in the corpus or not.
      profile.totalUses = own.reduce((sum, [, use]) => sum + use.count, 0);
      profile.lastUsed = own.map(([, use]) => use.last).sort().at(-1) ?? '';
    });
}

/** Installed skill -> corpus ids: the same path when there is one, otherwise every corpus skill with that name. */
function corpusMatcher(corpusSkills) {
  const ids = new Set(corpusSkills.map((skill) => skill.id));
  const idsByName = new Map();
  corpusSkills.forEach(({ id, name }) => idsByName.set(name, [...(idsByName.get(name) ?? []), id]));
  return (skill) => (ids.has(skill.path) ? [skill.path] : idsByName.get(skill.name) ?? []);
}

export async function readProfileSkills(hermesHome, profileIds, corpusSkills) {
  const profiles = await Promise.all(
    profileIds.map((id) => readProfile(id, id === 'default' ? hermesHome : path.join(hermesHome, 'profiles', id))),
  );
  dropCopiedUses(profiles);

  const match = corpusMatcher(corpusSkills);
  return profiles.map(({ history, id, installed, lastUsed, totalUses, uses }) => {
    const skills = {};
    const lastUses = [...uses.values()].map(({ last }) => Date.parse(last));
    let outsideCorpus = 0;
    installed.forEach((skill) => {
      const matches = match(skill);
      if (matches.length === 0) outsideCorpus += 1;
      const use = uses.get(skill.name) ?? uses.get(path.posix.basename(skill.path));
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
    return { id, history, totalUses, lastUsed: lastUsed.slice(0, 10), installed: installed.length, outsideCorpus, skills };
  });
}

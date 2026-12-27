// Reads the role description of each Hermes profile. Only `description` is taken from profile.yaml.

import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';

async function readDescription(file) {
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
  try {
    return String(YAML.parse(text)?.description ?? '').trim() || null;
  } catch (error) {
    throw new Error(`Could not parse ${file}: ${error.message}`);
  }
}

/** The default profile lives in the Hermes home itself, the others in `profiles/<name>`. */
export async function readProfileRoles(hermesHome) {
  const profilesDir = path.join(hermesHome, 'profiles');
  const names = await fs.readdir(profilesDir).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });

  const sources = [
    ['default', hermesHome],
    ...names.sort().map((name) => [name, path.join(profilesDir, name)]),
  ];
  const profiles = [];
  for (const [id, dir] of sources) {
    const description = await readDescription(path.join(dir, 'profile.yaml'));
    if (description) profiles.push({ id, description });
  }
  return profiles;
}

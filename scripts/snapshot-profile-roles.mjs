// Saves what the app needs to know about each Hermes profile: its role description, and which corpus skills it
// has installed, disabled and used. Reads the skill corpus to match names, and never writes it.

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import { readProfileRoles } from './lib/profile-roles.mjs';
import { readProfileSkills } from './lib/profile-skills.mjs';
import { usableProfileSkills } from '../src/lib/skillStatus.mjs';

const { values } = parseArgs({
  options: {
    'hermes-home': { type: 'string', default: path.join(os.homedir(), '.hermes') },
    corpus: { type: 'string', default: 'data/skills-corpus.json' },
    output: { type: 'string', default: 'data/profile-roles.json' },
    'skills-output': { type: 'string', default: 'data/profile-skills.json' },
  },
});

const save = async (file, profiles) => {
  const output = path.resolve(file);
  await writeFileAtomic(output, `${JSON.stringify({ generatedAt: new Date().toISOString(), profiles }, null, 2)}\n`);
  return output;
};

const hermesHome = values['hermes-home'].replace(/^~(?=\/|$)/, os.homedir());
const roles = await readProfileRoles(hermesHome);
if (roles.length === 0) {
  console.error(`No profile role descriptions found in ${hermesHome}`);
  process.exit(1);
}

// Everything is read before anything is saved, so a failure leaves both snapshots as they were.
const corpus = JSON.parse(await fs.readFile(values.corpus, 'utf8'));
const previous = usableProfileSkills(
  await fs.readFile(path.resolve(values['skills-output']), 'utf8').then(JSON.parse).catch(() => null), // none yet, or unusable
);
const profiles = await readProfileSkills(hermesHome, roles.map(({ id }) => id), corpus.skills, previous?.profiles);

const rolesFile = await save(values.output, roles);
console.log(`Saved ${roles.length} role descriptions (${roles.map(({ id }) => id).join(', ')}) to ${rolesFile}`);

const skillsFile = await save(values['skills-output'], profiles.map(({ outsideCorpus, ...profile }) => profile));
console.log(`Saved installed skills to ${skillsFile}`);
const HISTORY_NOTES = { copied: ' (history copied from another profile, not counted)', none: ' (no use recorded yet)' };
profiles.forEach(({ history, id, outsideCorpus, skills }) => {
  const entries = Object.values(skills);
  console.log(
    `  ${id}: ${entries.length} corpus skills installed, ${entries.filter((skill) => skill.disabled).length} disabled, ` +
      `${entries.filter((skill) => skill.uses).length} used${HISTORY_NOTES[history] ?? ''}, ${outsideCorpus} more not in the corpus`,
  );
});

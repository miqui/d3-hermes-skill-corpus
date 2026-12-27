// Saves profile role descriptions for the "Profile fit" view. Never reads or writes the skill corpus.

import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import { readProfileRoles } from './lib/profile-roles.mjs';

const { values } = parseArgs({
  options: {
    'hermes-home': { type: 'string', default: path.join(os.homedir(), '.hermes') },
    output: { type: 'string', default: 'data/profile-roles.json' },
  },
});

const hermesHome = values['hermes-home'].replace(/^~(?=\/|$)/, os.homedir());
const profiles = await readProfileRoles(hermesHome);
if (profiles.length === 0) {
  console.error(`No profile role descriptions found in ${hermesHome}`);
  process.exit(1);
}

const output = path.resolve(values.output);
await writeFileAtomic(output, `${JSON.stringify({ generatedAt: new Date().toISOString(), profiles }, null, 2)}\n`);
console.log(`Saved ${profiles.length} role descriptions (${profiles.map(({ id }) => id).join(', ')}) to ${output}`);

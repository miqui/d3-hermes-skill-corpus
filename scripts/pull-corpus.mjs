#!/usr/bin/env node
// Download the latest corpus from S3 into data/skills-corpus.json.
//
// Usage: node scripts/pull-corpus.mjs [--bucket NAME] [--key KEY] [--output FILE]

import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import {
  CorpusStoreError,
  LATEST_KEY,
  createCorpusStore,
  createS3Client,
  resolveBucket,
  resolveRegion,
  validateCorpus,
} from './lib/s3-corpus-store.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_OUTPUT = path.join(projectRoot, 'data', 'skills-corpus.json');

export const USAGE = `Usage: npm run corpus:pull -- [options]

  --bucket NAME   source bucket (default: $CORPUS_S3_BUCKET or hermes-agent-skill-corpus)
  --key KEY       object key (default: ${LATEST_KEY}; e.g. archive/<timestamp>/skills-corpus.json)
  --output FILE   where to write (default: data/skills-corpus.json)
  -h, --help      show this help
`;

/**
 * @param {string[]} argv
 * @param {object} [deps] injectable for tests: env, stdout, stderr, client, fs
 * @returns {Promise<number>} process exit code
 */
export async function runPull(argv, deps = {}) {
  const {
    env = process.env,
    stdout = (line) => console.log(line),
    stderr = (line) => console.error(line),
    client,
    fs,
  } = deps;

  try {
    let values;
    try {
      ({ values } = parseArgs({
        args: argv,
        options: {
          bucket: { type: 'string' },
          key: { type: 'string' },
          output: { type: 'string' },
          help: { type: 'boolean', short: 'h', default: false },
        },
        strict: true,
      }));
    } catch (error) {
      stderr(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    if (values.help) {
      stdout(USAGE);
      return 0;
    }

    const bucket = resolveBucket({ flag: values.bucket, env });
    const region = resolveRegion(env);
    const key = values.key || LATEST_KEY;
    const output = values.output ? path.resolve(values.output) : DEFAULT_OUTPUT;

    const store = createCorpusStore({ client: client ?? createS3Client(env), bucket, region });
    const object = await store.getObject(key); // throws on checksum mismatch
    const { skillCount } = validateCorpus(object.body, `Downloaded ${object.uri}`);

    await writeFileAtomic(output, object.body, fs);

    stdout(`Downloaded ${object.uri}`);
    stdout(
      object.checksumVerified
        ? `Checksum OK (sha256 ${object.sha256})`
        : `No sha256 metadata on object; computed sha256 ${object.sha256} (not verified)`,
    );
    stdout(`Wrote ${output}: ${skillCount} skills, ${object.body.length} bytes`);
    return 0;
  } catch (error) {
    if (error instanceof CorpusStoreError) {
      stderr(`Error: ${error.message}`);
    } else {
      stderr(`Unexpected error: ${error?.message || error}`);
    }
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await runPull(process.argv.slice(2));
}

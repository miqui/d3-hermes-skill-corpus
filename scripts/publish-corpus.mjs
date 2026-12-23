#!/usr/bin/env node
// Publish data/skills-corpus.json to S3 (latest/ + immutable archive/ copy).
// Creates and sets up the bucket first if needed.
//
// Usage: node scripts/publish-corpus.mjs [--input FILE] [--bucket NAME] [--dry-run] [--no-archive]

import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  CorpusStoreError,
  createCorpusStore,
  createS3Client,
  planPublish,
  resolveBucket,
  resolveRegion,
  s3Uri,
} from './lib/s3-corpus-store.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_INPUT = path.join(projectRoot, 'data', 'skills-corpus.json');

export const USAGE = `Usage: npm run corpus:publish -- [options]

  --input FILE    corpus JSON to publish (default: data/skills-corpus.json)
  --bucket NAME   target bucket (default: $CORPUS_S3_BUCKET or hermes-agent-skill-corpus)
                  created (private, versioned) if it does not exist
  --dry-run       validate and print what would be uploaded; makes no S3 calls
  --no-archive    only update latest/, skip the archive/<timestamp>/ copy
  -h, --help      show this help
`;

/**
 * @param {string[]} argv
 * @param {object} [deps] injectable for tests: env, stdout, stderr, now, client, readFile
 * @returns {Promise<number>} process exit code
 */
export async function runPublish(argv, deps = {}) {
  const {
    env = process.env,
    stdout = (line) => console.log(line),
    stderr = (line) => console.error(line),
    now = () => new Date(),
    client,
    readFile = fs.readFile,
  } = deps;

  try {
    let values;
    try {
      ({ values } = parseArgs({
        args: argv,
        options: {
          input: { type: 'string' },
          bucket: { type: 'string' },
          'dry-run': { type: 'boolean', default: false },
          'no-archive': { type: 'boolean', default: false },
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

    const input = values.input ? path.resolve(values.input) : DEFAULT_INPUT;
    const bucket = resolveBucket({ flag: values.bucket, env });
    const region = resolveRegion(env);
    const archive = !values['no-archive'];

    let body;
    try {
      body = await readFile(input);
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new CorpusStoreError(
          `Input file not found: ${input}. Run "npm run corpus:generate" first or pass --input FILE.`,
          { code: 'INPUT_MISSING', cause: error },
        );
      }
      throw new CorpusStoreError(`Could not read ${input}: ${error.message}`, { code: 'INPUT_UNREADABLE', cause: error });
    }

    // Validates first: a bad file fails here, before any S3 client exists.
    const plan = planPublish({ body, now, archive });

    if (values['dry-run']) {
      stdout('[dry-run] Validation passed. No S3 calls were made.');
      stdout(`Input:   ${input}`);
      stdout(`Bucket:  ${bucket} (region ${region})`);
      stdout(`Skills:  ${plan.skillCount} (generatedAt ${plan.generatedAt})`);
      stdout(`Bytes:   ${plan.bytes}`);
      stdout(`SHA-256: ${plan.sha256}`);
      stdout('Would upload:');
      for (const key of plan.keys) stdout(`  ${s3Uri(bucket, key)}`);
      stdout('The bucket was not checked. A real publish creates it (private, versioned) if it does not exist.');
      return 0;
    }

    const store = createCorpusStore({ client: client ?? createS3Client(env), bucket, region, now });
    await store.ensureBucket((level, message) =>
      level === 'warning' ? stderr(`Warning: ${message}`) : stdout(message),
    );
    const result = await store.publish({ body, archive });
    stdout(`Validated ${input}: ${result.skillCount} skills, ${result.bytes} bytes, sha256 ${result.sha256}`);
    for (const item of result.uploaded) stdout(`Uploaded ${item.uri}`);
    stdout(`Latest corpus: ${s3Uri(bucket, result.uploaded.at(-1).key)}`);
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
  process.exitCode = await runPublish(process.argv.slice(2));
}

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  GetBucketVersioningCommand,
  GetPublicAccessBlockCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { runPublish } from '../scripts/publish-corpus.mjs';
import { awsError, corpusText, makeCorpus, makeIo, makeTempDir } from './helpers.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXED = new Date('2026-12-21T15:30:00Z');
const s3Mock = mockClient(S3Client);

let dir;
let input;
before(async () => {
  dir = await makeTempDir();
  input = path.join(dir, 'corpus.json');
  await fs.writeFile(input, corpusText(makeCorpus(3)));
});
after(() => fs.rm(dir, { recursive: true, force: true }));
/** Reset to a bucket that exists and is fully set up (see ensure-bucket.test.mjs for the rest). */
function mockReadyBucket() {
  s3Mock.reset();
  s3Mock.on(HeadBucketCommand).resolves({});
  s3Mock.on(GetPublicAccessBlockCommand).resolves({
    PublicAccessBlockConfiguration: {
      BlockPublicAcls: true,
      IgnorePublicAcls: true,
      BlockPublicPolicy: true,
      RestrictPublicBuckets: true,
    },
  });
  s3Mock.on(GetBucketVersioningCommand).resolves({ Status: 'Enabled' });
}
beforeEach(mockReadyBucket);
afterEach(() => s3Mock.reset());

function publish(args, extra = {}) {
  const io = makeIo();
  const client = new S3Client({ region: 'us-east-1' });
  const promise = runPublish(['--input', input, ...args], {
    env: {},
    now: () => FIXED,
    client,
    stdout: io.stdout,
    stderr: io.stderr,
    ...extra,
  });
  return promise.then((code) => ({ code, io }));
}

describe('runPublish', () => {
  it('uploads archive + latest and prints s3:// URIs', async () => {
    s3Mock.on(PutObjectCommand).resolves({});
    const { code, io } = await publish([]);
    assert.equal(code, 0, io.err.join('\n'));
    const text = io.out.join('\n');
    assert.match(text, /3 skills/);
    assert.match(text, /Uploaded s3:\/\/hermes-agent-skill-corpus\/archive\/20261221T153000Z\/skills-corpus\.json/);
    assert.match(text, /Uploaded s3:\/\/hermes-agent-skill-corpus\/latest\/skills-corpus\.json/);
    assert.equal(s3Mock.commandCalls(PutObjectCommand).length, 2);
  });

  it('--bucket overrides CORPUS_S3_BUCKET which overrides the default', async () => {
    s3Mock.on(PutObjectCommand).resolves({});
    await publish(['--bucket', 'flag-bucket'], { env: { CORPUS_S3_BUCKET: 'env-bucket' } });
    assert.equal(s3Mock.commandCalls(PutObjectCommand)[0].args[0].input.Bucket, 'flag-bucket');
    mockReadyBucket();
    s3Mock.on(PutObjectCommand).resolves({});
    await publish([], { env: { CORPUS_S3_BUCKET: 'env-bucket' } });
    assert.equal(s3Mock.commandCalls(PutObjectCommand)[0].args[0].input.Bucket, 'env-bucket');
  });

  it('--no-archive uploads only latest', async () => {
    s3Mock.on(PutObjectCommand).resolves({});
    const { code, io } = await publish(['--no-archive']);
    assert.equal(code, 0);
    const keys = s3Mock.commandCalls(PutObjectCommand).map((c) => c.args[0].input.Key);
    assert.deepEqual(keys, ['latest/skills-corpus.json']);
    assert.ok(!io.out.join('\n').includes('archive/'));
  });

  it('--dry-run makes zero S3 calls and prints keys, bytes and sha256', async () => {
    s3Mock.on(PutObjectCommand).resolves({});
    const { code, io } = await publish(['--dry-run']);
    assert.equal(code, 0);
    assert.equal(s3Mock.calls().length, 0);
    const text = io.out.join('\n');
    const bytes = (await fs.stat(input)).size;
    assert.match(text, /\[dry-run\]/);
    assert.ok(text.includes(`Bytes:   ${bytes}`));
    assert.match(text, /SHA-256: [0-9a-f]{64}/);
    assert.ok(text.includes('s3://hermes-agent-skill-corpus/latest/skills-corpus.json'));
    assert.ok(text.includes('s3://hermes-agent-skill-corpus/archive/20261221T153000Z/skills-corpus.json'));
  });

  it('--dry-run never constructs a real client (works without credentials/injected client)', async () => {
    const io = makeIo();
    const code = await runPublish(['--input', input, '--dry-run', '--no-archive'], {
      env: {},
      stdout: io.stdout,
      stderr: io.stderr,
    });
    assert.equal(code, 0);
    assert.equal(s3Mock.calls().length, 0);
    assert.match(io.out.join('\n'), /latest\/skills-corpus\.json/);
  });

  it('fails clearly on a missing input file', async () => {
    const { code, io } = await publish(['--input', path.join(dir, 'nope.json')]);
    assert.equal(code, 1);
    assert.match(io.err.join('\n'), /Input file not found.*corpus:generate/);
    assert.equal(s3Mock.calls().length, 0);
  });

  it('fails on invalid JSON and on count mismatch without touching S3', async () => {
    const badJson = path.join(dir, 'bad.json');
    await fs.writeFile(badJson, '{broken');
    let result = await publish(['--input', badJson]);
    assert.equal(result.code, 1);
    assert.match(result.io.err.join('\n'), /not valid JSON/);

    const mismatch = path.join(dir, 'mismatch.json');
    await fs.writeFile(mismatch, corpusText(makeCorpus(2, { stats: { skillCount: 7 } })));
    result = await publish(['--input', mismatch, '--dry-run']);
    assert.equal(result.code, 1);
    assert.match(result.io.err.join('\n'), /does not match skills\.length/);
    assert.equal(s3Mock.calls().length, 0);
  });

  it('rejects structurally malformed corpora before any S3 call', async () => {
    const malformed = path.join(dir, 'malformed.json');
    const corpus = makeCorpus(2);
    corpus.skills[1] = null;
    await fs.writeFile(malformed, corpusText(corpus));
    const result = await publish(['--input', malformed]);
    assert.equal(result.code, 1);
    assert.match(result.io.err.join('\n'), /skills\[1\] must be an object/);
    assert.equal(s3Mock.calls().length, 0);
  });

  it('maps NoSuchBucket', async () => {
    s3Mock.on(PutObjectCommand).rejects(awsError('NoSuchBucket'));
    const { code, io } = await publish(['--bucket', 'ghost']);
    assert.equal(code, 1);
    assert.match(io.err.join('\n'), /Bucket "ghost" does not exist/);
  });

  it('maps AccessDenied', async () => {
    s3Mock.on(PutObjectCommand).rejects(awsError('AccessDenied', 'Access Denied', 403));
    const { code, io } = await publish([]);
    assert.equal(code, 1);
    assert.match(io.err.join('\n'), /Access denied for PutObject/);
  });

  it('maps missing credentials', async () => {
    s3Mock
      .on(PutObjectCommand)
      .rejects(awsError('CredentialsProviderError', 'Could not load credentials from any providers'));
    const { code, io } = await publish([]);
    assert.equal(code, 1);
    assert.match(io.err.join('\n'), /No AWS credentials found/);
  });

  it('returns exit code 2 for unknown flags and prints usage for --help', async () => {
    let result = await publish(['--bogus']);
    assert.equal(result.code, 2);
    assert.match(result.io.err.join('\n'), /Usage:/);
    result = await publish(['--help']);
    assert.equal(result.code, 0);
    assert.match(result.io.out.join('\n'), /--dry-run/);
  });

  it('runs main only when invoked directly (CLI dry-run via a subprocess)', async () => {
    const { stdout } = await execFileAsync(
      process.execPath,
      [path.join(projectRoot, 'scripts', 'publish-corpus.mjs'), '--dry-run', '--input', input],
      { env: { PATH: process.env.PATH } },
    );
    assert.match(stdout, /\[dry-run\] Validation passed/);
  });
});

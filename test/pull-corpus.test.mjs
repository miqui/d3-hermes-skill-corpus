import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { writeFileAtomic } from '../scripts/lib/atomic-write.mjs';
import { sha256Hex } from '../scripts/lib/s3-corpus-store.mjs';
import { runPull } from '../scripts/pull-corpus.mjs';
import { awsError, corpusText, makeCorpus, makeIo, makeTempDir, sdkBody } from './helpers.mjs';

const s3Mock = mockClient(S3Client);
let dir;
let output;

before(async () => {
  dir = await makeTempDir();
});
after(() => fs.rm(dir, { recursive: true, force: true }));
beforeEach(async () => {
  s3Mock.reset();
  output = path.join(dir, `out-${Math.random().toString(16).slice(2)}`, 'skills-corpus.json');
});
afterEach(() => s3Mock.reset());

async function pull(args = [], extra = {}) {
  const io = makeIo();
  const code = await runPull(['--output', output, ...args], {
    env: {},
    client: new S3Client({ region: 'us-east-1' }),
    stdout: io.stdout,
    stderr: io.stderr,
    ...extra,
  });
  return { code, io };
}

const exists = (file) => fs.access(file).then(() => true, () => false);

describe('runPull', () => {
  it('rejects a structurally malformed corpus and leaves the existing output untouched', async () => {
    await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.writeFile(output, 'previous good content');
    const bad = makeCorpus(2);
    bad.skills[0] = null;
    s3Mock.on(GetObjectCommand).resolves({ Body: sdkBody(Buffer.from(corpusText(bad))) });
    const { code, io } = await pull();
    assert.equal(code, 1);
    assert.match(io.err.join('\n'), /skills\[0\] must be an object/);
    assert.equal(await fs.readFile(output, 'utf8'), 'previous good content');
    assert.deepEqual(await fs.readdir(path.dirname(output)), ['skills-corpus.json']);
  });

  it('does not create the output file when the downloaded corpus is malformed', async () => {
    const bad = makeCorpus(2);
    bad.skills[1].tags = 'not-an-array';
    s3Mock.on(GetObjectCommand).resolves({ Body: sdkBody(Buffer.from(corpusText(bad))) });
    const { code, io } = await pull();
    assert.equal(code, 1);
    assert.match(io.err.join('\n'), /skills\[1\]\.tags must be an array of strings/);
    assert.equal(await exists(output), false);
  });
  it('downloads latest, verifies sha256 and writes the file', async () => {
    const body = Buffer.from(corpusText(makeCorpus(5)));
    s3Mock.on(GetObjectCommand).resolves({ Body: sdkBody(body), Metadata: { sha256: sha256Hex(body) } });
    const { code, io } = await pull();
    assert.equal(code, 0, io.err.join('\n'));
    assert.deepEqual(await fs.readFile(output), body);
    const text = io.out.join('\n');
    assert.match(text, /Downloaded s3:\/\/hermes-agent-skill-corpus\/latest\/skills-corpus\.json/);
    assert.match(text, /Checksum OK/);
    assert.match(text, /5 skills/);
    assert.deepEqual(s3Mock.commandCalls(GetObjectCommand)[0].args[0].input, {
      Bucket: 'hermes-agent-skill-corpus',
      Key: 'latest/skills-corpus.json',
    });
  });

  it('honours --bucket and --key', async () => {
    const body = Buffer.from(corpusText());
    s3Mock.on(GetObjectCommand).resolves({ Body: sdkBody(body) });
    const { code } = await pull(['--bucket', 'other', '--key', 'archive/20261221T153000Z/skills-corpus.json']);
    assert.equal(code, 0);
    assert.deepEqual(s3Mock.commandCalls(GetObjectCommand)[0].args[0].input, {
      Bucket: 'other',
      Key: 'archive/20261221T153000Z/skills-corpus.json',
    });
  });

  it('warns but succeeds when the object has no sha256 metadata', async () => {
    s3Mock.on(GetObjectCommand).resolves({ Body: sdkBody(Buffer.from(corpusText())) });
    const { code, io } = await pull();
    assert.equal(code, 0);
    assert.match(io.out.join('\n'), /No sha256 metadata.*not verified/);
    assert.ok(await exists(output));
  });

  it('refuses a checksum mismatch and leaves the existing file untouched', async () => {
    await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.writeFile(output, 'previous good content');
    s3Mock.on(GetObjectCommand).resolves({
      Body: sdkBody(Buffer.from(corpusText())),
      Metadata: { sha256: 'f'.repeat(64) },
    });
    const { code, io } = await pull();
    assert.equal(code, 1);
    assert.match(io.err.join('\n'), /Checksum mismatch/);
    assert.equal(await fs.readFile(output, 'utf8'), 'previous good content');
  });

  it('refuses invalid JSON even when the checksum matches', async () => {
    const body = Buffer.from('{"not": "a corpus"}');
    s3Mock.on(GetObjectCommand).resolves({ Body: sdkBody(body), Metadata: { sha256: sha256Hex(body) } });
    const { code, io } = await pull();
    assert.equal(code, 1);
    assert.match(io.err.join('\n'), /failed validation/);
    assert.equal(await exists(output), false);
  });

  it('maps NoSuchKey and AccessDenied and missing credentials', async () => {
    s3Mock.on(GetObjectCommand).rejects(awsError('NoSuchKey'));
    let result = await pull();
    assert.equal(result.code, 1);
    assert.match(result.io.err.join('\n'), /Object not found: s3:\/\/hermes-agent-skill-corpus\/latest/);

    s3Mock.reset();
    s3Mock.on(GetObjectCommand).rejects(awsError('AccessDenied', 'denied', 403));
    result = await pull();
    assert.match(result.io.err.join('\n'), /Access denied for GetObject/);

    s3Mock.reset();
    s3Mock.on(GetObjectCommand).rejects(awsError('CredentialsProviderError', 'Could not load credentials'));
    result = await pull();
    assert.match(result.io.err.join('\n'), /No AWS credentials found/);
  });
});

describe('writeFileAtomic', () => {
  it('writes via temp file + rename and leaves no temp files', async () => {
    const target = path.join(dir, 'atomic', 'file.json');
    const calls = [];
    const spy = {
      mkdir: (...a) => (calls.push('mkdir'), fs.mkdir(...a)),
      writeFile: (file, ...a) => (calls.push(['writeFile', path.basename(file)]), fs.writeFile(file, ...a)),
      rename: (from, to) => (calls.push(['rename', path.basename(from), path.basename(to)]), fs.rename(from, to)),
      rm: fs.rm,
    };
    await writeFileAtomic(target, 'hello', spy);
    assert.equal(await fs.readFile(target, 'utf8'), 'hello');
    const [, writeCall, renameCall] = calls;
    assert.match(writeCall[1], /^\.file\.json\..*\.tmp$/);
    assert.equal(renameCall[1], writeCall[1]); // wrote to the temp name…
    assert.equal(renameCall[2], 'file.json'); // …then renamed over the target
    assert.deepEqual(await fs.readdir(path.dirname(target)), ['file.json']);
  });

  it('keeps the old file and removes the temp file when rename fails', async () => {
    const target = path.join(dir, 'atomic-fail', 'file.json');
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, 'old');
    const failing = { ...fs, rename: async () => Promise.reject(new Error('disk on fire')) };
    await assert.rejects(writeFileAtomic(target, 'new', failing), /disk on fire/);
    assert.equal(await fs.readFile(target, 'utf8'), 'old');
    assert.deepEqual(await fs.readdir(path.dirname(target)), ['file.json']);
  });

  it('runPull reports a write failure as an error and leaves no partial output', async () => {
    const body = Buffer.from(corpusText());
    s3Mock.on(GetObjectCommand).resolves({ Body: sdkBody(body), Metadata: { sha256: sha256Hex(body) } });
    const failing = { ...fs, rename: async () => Promise.reject(new Error('rename failed')) };
    const { code, io } = await pull([], { fs: failing });
    assert.equal(code, 1);
    assert.match(io.err.join('\n'), /rename failed/);
    assert.equal(await exists(output), false);
    assert.deepEqual(await fs.readdir(path.dirname(output)), []);
  });
});

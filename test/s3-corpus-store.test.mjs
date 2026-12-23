import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Readable } from 'node:stream';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import {
  ARCHIVE_PREFIX,
  CorpusStoreError,
  DEFAULT_BUCKET,
  LATEST_KEY,
  MAX_TREE_DEPTH,
  archiveKey,
  createCorpusStore,
  createS3Client,
  describeS3Error,
  formatArchiveTimestamp,
  planPublish,
  resolveBucket,
  sha256Hex,
  validateCorpus,
} from '../scripts/lib/s3-corpus-store.mjs';
import { awsError, corpusText, makeCorpus, sdkBody } from './helpers.mjs';

const FIXED = new Date('2026-12-21T15:30:00.123Z');
const REAL_CORPUS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'skills-corpus.json');
const s3Mock = mockClient(S3Client);

beforeEach(() => s3Mock.reset());
afterEach(() => s3Mock.reset());

const newStore = (extra = {}) =>
  createCorpusStore({ client: new S3Client({ region: 'us-east-1' }), now: () => FIXED, ...extra });

describe('key layout', () => {
  it('uses the documented constants', () => {
    assert.equal(DEFAULT_BUCKET, 'hermes-agent-skill-corpus');
    assert.equal(LATEST_KEY, 'latest/skills-corpus.json');
    assert.equal(ARCHIVE_PREFIX, 'archive/');
  });

  it('formats UTC timestamps as YYYYMMDDTHHMMSSZ without milliseconds', () => {
    assert.equal(formatArchiveTimestamp(FIXED), '20261221T153000Z');
    assert.match(formatArchiveTimestamp(new Date()), /^\d{8}T\d{6}Z$/);
    // A non-UTC-looking instant is still rendered in UTC.
    assert.equal(formatArchiveTimestamp(new Date('2026-12-21T23:59:59-05:00')), '20261222T045959Z');
  });

  it('builds archive keys', () => {
    assert.equal(archiveKey(FIXED), 'archive/20261221T153000Z/skills-corpus.json');
  });

  it('rejects an invalid clock value', () => {
    assert.throws(() => formatArchiveTimestamp(new Date('nope')), CorpusStoreError);
  });
});

describe('configuration', () => {
  it('resolves bucket: flag > env > default; blank env counts as unset', () => {
    assert.equal(resolveBucket({ env: {} }), DEFAULT_BUCKET);
    assert.equal(resolveBucket({ env: { CORPUS_S3_BUCKET: '' } }), DEFAULT_BUCKET);
    assert.equal(resolveBucket({ env: { CORPUS_S3_BUCKET: 'from-env' } }), 'from-env');
    assert.equal(resolveBucket({ flag: 'from-flag', env: { CORPUS_S3_BUCKET: 'from-env' } }), 'from-flag');
  });

  it('creates a client with default region and no endpoint override', async () => {
    const client = createS3Client({});
    assert.equal(await client.config.region(), 'us-east-1');
    assert.equal(client.config.forcePathStyle, false);
  });

  it('honours AWS_REGION and CORPUS_S3_ENDPOINT (path-style)', async () => {
    const client = createS3Client({ AWS_REGION: 'eu-west-2', CORPUS_S3_ENDPOINT: 'http://localhost:4566' });
    assert.equal(await client.config.region(), 'eu-west-2');
    assert.equal(client.config.forcePathStyle, true);
    const endpoint = await client.config.endpoint();
    assert.equal(endpoint.hostname, 'localhost');
  });
});

describe('validateCorpus', () => {
  it('accepts a consistent corpus', () => {
    const result = validateCorpus(corpusText(makeCorpus(4)));
    assert.equal(result.skillCount, 4);
    assert.equal(result.generatedAt, '2026-12-21T15:00:00.000Z');
  });

  it('rejects malformed JSON', () => {
    assert.throws(() => validateCorpus('{not json'), /not valid JSON/);
  });

  it('rejects a skillCount mismatch', () => {
    const bad = makeCorpus(3, { stats: { skillCount: 5 } });
    assert.throws(() => validateCorpus(corpusText(bad)), /stats\.skillCount \(5\) does not match skills\.length \(3\)/);
  });

  it('rejects missing skills / tree', () => {
    assert.throws(() => validateCorpus('{"stats":{"skillCount":0}}'), /"skills" must be an array.*"tree" must be an object/);
    assert.throws(() => validateCorpus('[]'), /must be a JSON object/);
  });

  it('accepts the real generated data/skills-corpus.json', async () => {
    const real = await fs.readFile(REAL_CORPUS);
    const result = validateCorpus(real);
    assert.ok(result.skillCount > 0);
  });

  const reject = (mutate, pattern) => {
    const corpus = makeCorpus(4);
    mutate(corpus);
    assert.throws(() => validateCorpus(corpusText(corpus)), pattern);
  };

  it('rejects malformed skill records and names the offending path', () => {
    reject((c) => (c.skills[0] = null), /skills\[0\] must be an object/);
    reject((c) => delete c.skills[3].id, /skills\[3\]\.id must be a non-empty string/);
    reject((c) => (c.skills[1].name = ''), /skills\[1\]\.name must be a non-empty string/);
    reject((c) => delete c.skills[2].path, /skills\[2\]\.path must be a non-empty string/);
    reject((c) => (c.skills[2].tags = 'a,b'), /skills\[2\]\.tags must be an array of strings/);
    reject((c) => (c.skills[2].tags = ['a', 5]), /skills\[2\]\.tags must be an array of strings/);
    reject((c) => (c.skills[0].relatedSkills = {}), /skills\[0\]\.relatedSkills must be an array of strings/);
  });

  it('requires slug, tags, relatedSkills and categoryPath (explorer reads them unconditionally)', () => {
    reject((c) => delete c.skills[1].tags, /skills\[1\]\.tags must be an array of strings/);
    reject((c) => delete c.skills[2].relatedSkills, /skills\[2\]\.relatedSkills must be an array of strings/);
    reject((c) => delete c.skills[3].slug, /skills\[3\]\.slug must be a non-empty string/);
    reject((c) => (c.skills[0].slug = ''), /skills\[0\]\.slug must be a non-empty string/);
    reject((c) => (c.skills[0].slug = 7), /skills\[0\]\.slug must be a non-empty string/);
    reject((c) => delete c.skills[2].categoryPath, /skills\[2\]\.categoryPath must be an array of strings/);
    reject((c) => (c.skills[1].description = { a: 1 }), /skills\[1\]\.description must be a string when present/);
  });

  it('rejects wrongly typed values the explorer renders directly, but allows them to be missing', () => {
    reject((c) => (c.skills[1].bodyMarkdown = 42), /skills\[1\]\.bodyMarkdown must be a string when present/);
    reject((c) => (c.sourceRoot = {}), /"sourceRoot" must be a string when present/);
    reject((c) => (c.stats.nodeCount = {}), /stats\.nodeCount must be a number when present/);
    reject((c) => (c.stats.maxDepth = {}), /stats\.maxDepth must be a number when present/);

    const corpus = makeCorpus(2, { stats: { skillCount: 2 } });
    delete corpus.sourceRoot;
    assert.equal(validateCorpus(corpusText(corpus)).skillCount, 2);
  });

  it('rejects the exact explorer-crashing payload from review', () => {
    assert.throws(
      () => validateCorpus('{"skills":[null],"tree":{},"stats":{"skillCount":1}}'),
      /skills\[0\] must be an object.*tree\.id must be a string/,
    );
  });

  it('rejects duplicate skill ids', () => {
    reject((c) => (c.skills[2].id = c.skills[0].id), /skills\[2\]\.id duplicates skills\[0\]\.id/);
  });

  it('rejects malformed nested tree nodes with their path', () => {
    reject(
      (c) => (c.tree.children = [{ id: 'g', name: 'g', type: 'group', children: [null] }]),
      /tree\.children\[0\]\.children\[0\] must be an object/,
    );
    reject(
      (c) => (c.tree.children = [{ id: 'g', name: 'g', type: 'group', children: [{ id: 1, name: 'x', type: 'skill' }] }]),
      /tree\.children\[0\]\.children\[0\]\.id must be a string/,
    );
    reject((c) => (c.tree.children = [{ id: 'g', name: 'g', type: 'weird' }]), /tree\.children\[0\]\.type must be one of/);
    reject((c) => (c.tree.children = 'nope'), /tree\.children must be an array when present/);
  });

  it('caps tree depth with a clear error', () => {
    const corpus = makeCorpus(1);
    let node = corpus.tree;
    for (let i = 0; i < MAX_TREE_DEPTH + 5; i += 1) {
      const child = { id: `n${i}`, name: `n${i}`, type: 'group', children: [] };
      node.children.push(child);
      node = child;
    }
    assert.throws(() => validateCorpus(corpusText(corpus)), /exceeds the maximum tree depth of 100/);
  });

  it('accepts a tree exactly at the maximum depth', () => {
    const corpus = makeCorpus(1);
    let node = corpus.tree;
    for (let i = 0; i < MAX_TREE_DEPTH; i += 1) {
      const child = { id: `n${i}`, name: `n${i}`, type: 'group', children: [] };
      node.children.push(child);
      node = child;
    }
    assert.equal(validateCorpus(corpusText(corpus)).skillCount, 1);
  });

  it('limits how many problems are listed', () => {
    const corpus = makeCorpus(30);
    corpus.skills.forEach((s) => delete s.id);
    assert.throws(() => validateCorpus(corpusText(corpus)), /\.\.\.and \d+ more/);
  });
});

describe('getObject deadline plumbing', () => {
  it('passes the abort signal to client.send and aborts a never-ending body', async () => {
    let sendOptions;
    const never = new Promise(() => {});
    const client = {
      send: async (_command, options) => {
        sendOptions = options;
        return { Body: { transformToByteArray: () => never } };
      },
    };
    const store = createCorpusStore({ client, bucket: 'b' });
    const controller = new AbortController();
    const pending = store.getObject(LATEST_KEY, { signal: controller.signal });
    setTimeout(() => controller.abort(new Error('deadline hit')), 20);
    await assert.rejects(pending, /deadline hit/);
    assert.equal(sendOptions.abortSignal, controller.signal);
  });

  it('still calls client.send(command) with no options when no signal is given', async () => {
    const args = [];
    const client = { send: async (...a) => (args.push(a), { Body: Buffer.from('{}') }) };
    await createCorpusStore({ client }).getObject();
    assert.equal(args[0].length, 1);
  });
});

describe('publish', () => {
  it('uploads archive then latest with correct PutObject params', async () => {
    s3Mock.on(PutObjectCommand).resolves({});
    const body = Buffer.from(corpusText(makeCorpus(3)));
    const result = await newStore({ bucket: 'my-bucket' }).publish({ body });

    const puts = s3Mock.commandCalls(PutObjectCommand).map((call) => call.args[0].input);
    assert.equal(puts.length, 2);
    assert.deepEqual(
      puts.map((p) => p.Key),
      ['archive/20261221T153000Z/skills-corpus.json', 'latest/skills-corpus.json'],
    );
    const expectedSha = sha256Hex(body);
    for (const put of puts) {
      assert.equal(put.Bucket, 'my-bucket');
      assert.equal(put.ContentType, 'application/json');
      assert.equal(put.ServerSideEncryption, 'AES256');
      assert.deepEqual(put.Metadata, {
        sha256: expectedSha,
        'skill-count': '3',
        'generated-at': '2026-12-21T15:00:00.000Z',
      });
      assert.equal(sha256Hex(put.Body), expectedSha);
    }
    assert.deepEqual(
      result.uploaded.map((u) => u.uri),
      [
        's3://my-bucket/archive/20261221T153000Z/skills-corpus.json',
        's3://my-bucket/latest/skills-corpus.json',
      ],
    );
  });

  it('skips the archive copy when archive=false', async () => {
    s3Mock.on(PutObjectCommand).resolves({});
    await newStore().publish({ body: corpusText(), archive: false });
    const keys = s3Mock.commandCalls(PutObjectCommand).map((c) => c.args[0].input.Key);
    assert.deepEqual(keys, [LATEST_KEY]);
  });

  it('uses the default bucket and the injected clock', async () => {
    s3Mock.on(PutObjectCommand).resolves({});
    await newStore().publish({ body: corpusText() });
    const first = s3Mock.commandCalls(PutObjectCommand)[0].args[0].input;
    assert.equal(first.Bucket, DEFAULT_BUCKET);
    assert.match(first.Key, /20261221T153000Z/);
  });

  it('validates before any S3 call', async () => {
    await assert.rejects(newStore().publish({ body: '{oops' }), /not valid JSON/);
    await assert.rejects(
      newStore().publish({ body: corpusText(makeCorpus(2, { stats: { skillCount: 9 } })) }),
      /does not match/,
    );
    assert.equal(s3Mock.calls().length, 0);
  });

  it('planPublish is pure (no client needed)', () => {
    const plan = planPublish({ body: corpusText(), now: () => FIXED, archive: true });
    assert.deepEqual(plan.keys, ['archive/20261221T153000Z/skills-corpus.json', LATEST_KEY]);
    assert.equal(plan.sha256.length, 64);
  });
});

describe('error mapping', () => {
  const ctx = { bucket: 'b', key: 'latest/skills-corpus.json', region: 'us-east-1', action: 'PutObject' };

  it('maps NoSuchBucket', () => {
    const error = describeS3Error(awsError('NoSuchBucket'), ctx);
    assert.equal(error.code, 'NO_SUCH_BUCKET');
    assert.match(error.message, /Bucket "b" does not exist.*--bucket/);
  });

  it('maps AccessDenied (by name and by 403)', () => {
    assert.equal(describeS3Error(awsError('AccessDenied'), ctx).code, 'ACCESS_DENIED');
    assert.equal(describeS3Error(awsError('Whatever', 'x', 403), ctx).code, 'ACCESS_DENIED');
    assert.match(describeS3Error(awsError('AccessDenied'), ctx).message, /PutObject on s3:\/\/b\/latest/);
  });

  it('maps missing credentials', () => {
    const error = describeS3Error(
      awsError('CredentialsProviderError', 'Could not load credentials from any providers'),
      ctx,
    );
    assert.equal(error.code, 'NO_CREDENTIALS');
    assert.match(error.message, /AWS_PROFILE/);
  });

  it('maps expired credentials, 404s, region redirects and unknown errors', () => {
    assert.equal(describeS3Error(awsError('ExpiredToken'), ctx).code, 'BAD_CREDENTIALS');
    assert.equal(describeS3Error(awsError('NoSuchKey'), ctx).code, 'NOT_FOUND');
    assert.equal(describeS3Error(awsError('NotFound', 'x', 404), ctx).code, 'NOT_FOUND');
    assert.equal(describeS3Error(awsError('PermanentRedirect', 'x', 301), ctx).code, 'WRONG_REGION');
    const other = describeS3Error(awsError('SlowDown', 'slow down'), ctx);
    assert.equal(other.code, 'S3_ERROR');
    assert.match(other.message, /SlowDown: slow down/);
  });

  it('store wraps SDK failures', async () => {
    s3Mock.on(PutObjectCommand).rejects(awsError('NoSuchBucket'));
    await assert.rejects(newStore({ bucket: 'gone' }).publish({ body: corpusText() }), (error) => {
      assert.ok(error instanceof CorpusStoreError);
      assert.equal(error.code, 'NO_SUCH_BUCKET');
      return true;
    });
  });
});

describe('download', () => {
  it('getObject returns bytes and verifies a matching sha256', async () => {
    const body = Buffer.from(corpusText());
    s3Mock.on(GetObjectCommand).resolves({ Body: sdkBody(body), Metadata: { sha256: sha256Hex(body).toUpperCase() } });
    const result = await newStore({ bucket: 'b' }).getObject();
    assert.deepEqual(result.body, body);
    assert.equal(result.checksumVerified, true);
    const input = s3Mock.commandCalls(GetObjectCommand)[0].args[0].input;
    assert.deepEqual(input, { Bucket: 'b', Key: LATEST_KEY });
  });

  it('getObject rejects a checksum mismatch', async () => {
    s3Mock.on(GetObjectCommand).resolves({ Body: sdkBody(Buffer.from(corpusText())), Metadata: { sha256: 'a'.repeat(64) } });
    await assert.rejects(newStore().getObject(), (error) => error.code === 'CHECKSUM_MISMATCH');
  });

  it('getObject works without metadata and with a plain readable stream', async () => {
    const body = Buffer.from(corpusText());
    s3Mock.on(GetObjectCommand).resolves({ Body: Readable.from([body.subarray(0, 10), body.subarray(10)]) });
    const result = await newStore().getObject('archive/x/skills-corpus.json');
    assert.equal(result.checksumVerified, false);
    assert.deepEqual(result.body, body);
  });

  it('head issues HeadObjectCommand and returns metadata', async () => {
    s3Mock.on(HeadObjectCommand).resolves({ Metadata: { 'skill-count': '3' }, ContentLength: 42 });
    const info = await newStore({ bucket: 'b' }).head();
    assert.equal(info.contentLength, 42);
    assert.deepEqual(info.metadata, { 'skill-count': '3' });
    assert.deepEqual(s3Mock.commandCalls(HeadObjectCommand)[0].args[0].input, { Bucket: 'b', Key: LATEST_KEY });
  });

  it('head maps a 404 to NOT_FOUND', async () => {
    s3Mock.on(HeadObjectCommand).rejects(awsError('NotFound', 'NotFound', 404));
    await assert.rejects(newStore().head(), (error) => error.code === 'NOT_FOUND');
  });
});

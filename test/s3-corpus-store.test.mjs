import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Readable } from 'node:stream';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import {
  ARCHIVE_PREFIX,
  CorpusStoreError,
  DEFAULT_BUCKET,
  LATEST_KEY,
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

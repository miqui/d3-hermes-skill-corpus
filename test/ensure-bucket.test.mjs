import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCorpusStore } from '../scripts/lib/s3-corpus-store.mjs';
import { runPublish } from '../scripts/publish-corpus.mjs';
import { awsError, corpusText, makeIo } from './helpers.mjs';

const ALL_BLOCKED = {
  BlockPublicAcls: true,
  IgnorePublicAcls: true,
  BlockPublicPolicy: true,
  RestrictPublicBuckets: true,
};
const WRITES = ['CreateBucketCommand', 'PutPublicAccessBlockCommand', 'PutBucketVersioningCommand'];

/** In-memory S3 that keeps bucket state between runs. `failures` maps a command name to an error. */
function fakeS3({ bucket = null, failures = {}, blockedByDefault = true } = {}) {
  const s3 = { bucket, failures, calls: [], objects: [] };
  const names = () => s3.calls.map((call) => call.name);
  s3.writes = () => names().filter((name) => WRITES.includes(name));
  s3.client = {
    async send(command) {
      const { name } = command.constructor;
      s3.calls.push({ name, input: command.input });
      if (s3.failures[name]) throw s3.failures[name];
      if (name === 'CreateBucketCommand') {
        s3.bucket = { publicAccess: blockedByDefault ? { ...ALL_BLOCKED } : undefined, versioning: undefined };
        return {};
      }
      if (!s3.bucket) throw name === 'HeadBucketCommand' ? awsError('NotFound', 'NotFound', 404) : awsError('NoSuchBucket', 'x', 404);
      switch (name) {
        case 'HeadBucketCommand':
          return {};
        case 'GetPublicAccessBlockCommand':
          if (!s3.bucket.publicAccess) throw awsError('NoSuchPublicAccessBlockConfiguration', 'x', 404);
          return { PublicAccessBlockConfiguration: s3.bucket.publicAccess };
        case 'PutPublicAccessBlockCommand':
          s3.bucket.publicAccess = command.input.PublicAccessBlockConfiguration;
          return {};
        case 'GetBucketVersioningCommand':
          return { Status: s3.bucket.versioning };
        case 'PutBucketVersioningCommand':
          s3.bucket.versioning = command.input.VersioningConfiguration.Status;
          return {};
        case 'PutObjectCommand':
          s3.objects.push(command.input.Key);
          return {};
        default:
          throw new Error(`unexpected command ${name}`);
      }
    },
  };
  return s3;
}

const readyBucket = (overrides = {}) => ({ publicAccess: { ...ALL_BLOCKED }, versioning: 'Enabled', ...overrides });
const denied = () => awsError('AccessDenied', 'Access Denied', 403);

async function ensure(s3, options = {}) {
  const log = [];
  const store = createCorpusStore({ client: s3.client, bucket: 'b', region: 'us-east-1', ...options });
  const report = (level, message) => log.push(`${level}: ${message}`);
  try {
    return { result: await store.ensureBucket(report), text: log.join('\n') };
  } catch (error) {
    return { error, text: log.join('\n') };
  }
}

describe('ensureBucket', () => {
  it('creates a missing bucket, enables versioning, and says so', async () => {
    const s3 = fakeS3();
    const { result, text } = await ensure(s3);
    assert.deepEqual(result, { created: true });
    assert.deepEqual(s3.bucket, readyBucket());
    assert.match(text, /info: Bucket "b" does not exist\. Creating it in us-east-1/);
    assert.match(text, /info: Created bucket "b" in us-east-1/);
    assert.match(text, /info: Enabled versioning on bucket "b"/);
  });

  it('is idempotent: a second run changes nothing and prints nothing', async () => {
    const s3 = fakeS3();
    await ensure(s3);
    s3.calls.length = 0;
    const { result, text } = await ensure(s3);
    assert.deepEqual(result, { created: false });
    assert.deepEqual(s3.writes(), []);
    assert.equal(text, '');
  });

  it('finishes the setup after a run that failed halfway, and the failed run still reports the creation', async () => {
    const s3 = fakeS3({ failures: { PutBucketVersioningCommand: awsError('InternalError', 'try again', 500) } });
    const first = await ensure(s3);
    assert.match(first.error.message, /PutBucketVersioning failed for s3:\/\/b: InternalError/);
    assert.match(first.text, /Created bucket "b"/);

    s3.failures = {};
    s3.calls.length = 0;
    const second = await ensure(s3);
    assert.deepEqual(second.result, { created: false });
    assert.deepEqual(s3.writes(), ['PutBucketVersioningCommand']);
    assert.deepEqual(s3.bucket, readyBucket());
  });

  it('sends a LocationConstraint only outside us-east-1', async () => {
    const createInput = (s3) => s3.calls.find((call) => call.name === 'CreateBucketCommand').input;
    const east = fakeS3();
    await ensure(east);
    assert.deepEqual(createInput(east), { Bucket: 'b' });
    const west = fakeS3();
    await ensure(west, { region: 'eu-west-2' });
    assert.deepEqual(createInput(west), {
      Bucket: 'b',
      CreateBucketConfiguration: { LocationConstraint: 'eu-west-2' },
    });
  });

  it('blocks public access on a bucket it created when that is not the default', async () => {
    const s3 = fakeS3({ blockedByDefault: false });
    const { text } = await ensure(s3);
    assert.deepEqual(s3.bucket.publicAccess, ALL_BLOCKED);
    assert.match(text, /Blocked public access on bucket "b"/);
  });

  it('warns about, but never changes, public access on a bucket that already existed', async () => {
    for (const publicAccess of [undefined, { ...ALL_BLOCKED, BlockPublicPolicy: false }]) {
      const s3 = fakeS3({ bucket: readyBucket({ publicAccess }) });
      const { text } = await ensure(s3);
      assert.deepEqual(s3.writes(), []);
      assert.match(text, /warning: Bucket "b" does not block all public access/);
    }
  });

  it('warns about, but does not re-enable, suspended versioning', async () => {
    const s3 = fakeS3({ bucket: readyBucket({ versioning: 'Suspended' }) });
    const { text } = await ensure(s3);
    assert.deepEqual(s3.writes(), []);
    assert.match(text, /warning: Versioning is suspended on bucket "b"/);
  });

  it('warns for each setting it may not read or change', async () => {
    const unreadable = fakeS3({
      bucket: readyBucket(),
      failures: { GetPublicAccessBlockCommand: denied(), GetBucketVersioningCommand: denied() },
    });
    let { result, text } = await ensure(unreadable);
    assert.deepEqual(result, { created: false });
    assert.match(text, /warning: Could not confirm that bucket "b" blocks public access.*GetPublicAccessBlock/);
    assert.match(text, /warning: Could not check versioning on bucket "b".*GetBucketVersioning/);

    const unwritable = fakeS3({ failures: { PutBucketVersioningCommand: denied() } });
    ({ result, text } = await ensure(unwritable));
    assert.deepEqual(result, { created: true });
    assert.match(text, /warning: Could not enable versioning on bucket "b"/);
    assert.doesNotMatch(text, /Enabled versioning/);
  });

  it('warns when an S3-compatible server lacks a feature', async () => {
    const s3 = fakeS3({
      bucket: readyBucket(),
      failures: { GetPublicAccessBlockCommand: awsError('NotImplemented', 'x', 501) },
    });
    const { result, text } = await ensure(s3);
    assert.deepEqual(result, { created: false });
    assert.match(text, /warning: Could not confirm that bucket "b" blocks public access/);
  });

  it('warns and never creates when the check itself is refused (403, or 400 for an expired token)', async () => {
    for (const status of [403, 400]) {
      const s3 = fakeS3({ failures: { HeadBucketCommand: awsError('UnknownError', 'UnknownError', status) } });
      const { result, text } = await ensure(s3);
      assert.deepEqual(result, { created: false });
      assert.deepEqual(s3.writes(), []);
      assert.match(text, /warning: Could not check bucket "b", so its setup was skipped/);
    }
  });

  it('uses the bucket when another run of the same account created it first', async () => {
    const s3 = fakeS3({ failures: { CreateBucketCommand: awsError('BucketAlreadyOwnedByYou', 'x', 409) } });
    const { send } = s3.client;
    s3.client.send = (command) => {
      const pending = send(command);
      if (command.constructor.name === 'CreateBucketCommand') s3.bucket = readyBucket();
      return pending;
    };
    const { result, text } = await ensure(s3);
    assert.deepEqual(result, { created: false });
    assert.match(text, /created by another run/);
  });

  it('fails when the bucket cannot be created', async () => {
    const cases = [
      [awsError('BucketAlreadyExists', 'x', 409), 'BUCKET_NAME_TAKEN', /already taken by another AWS account/],
      [denied(), 'ACCESS_DENIED', /Access denied for CreateBucket on s3:\/\/b/],
      [awsError('InvalidBucketName', 'bad name', 400), 'S3_ERROR', /CreateBucket failed.*InvalidBucketName/],
    ];
    for (const [failure, code, pattern] of cases) {
      const { error } = await ensure(fakeS3({ failures: { CreateBucketCommand: failure } }));
      assert.equal(error.code, code);
      assert.match(error.message, pattern);
    }
  });

  it('fails on other check errors, such as the wrong region or missing credentials', async () => {
    const redirect = fakeS3({ failures: { HeadBucketCommand: awsError('PermanentRedirect', 'x', 301) } });
    assert.equal((await ensure(redirect)).error.code, 'WRONG_REGION');
    const noCredentials = fakeS3({ failures: { HeadBucketCommand: awsError('CredentialsProviderError') } });
    assert.equal((await ensure(noCredentials)).error.code, 'NO_CREDENTIALS');
  });
});

describe('runPublish bucket setup', () => {
  const publish = async (s3, args = []) => {
    const io = makeIo();
    const code = await runPublish(['--input', 'corpus.json', '--bucket', 'b', ...args], {
      env: {},
      client: s3.client,
      readFile: async () => Buffer.from(corpusText()),
      stdout: io.stdout,
      stderr: io.stderr,
    });
    return { code, out: io.out.join('\n'), err: io.err.join('\n') };
  };

  it('creates the bucket before uploading, then reuses it', async () => {
    const s3 = fakeS3();
    const first = await publish(s3);
    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /Created bucket "b"[\s\S]*Uploaded s3:\/\/b\/latest/);
    const second = await publish(s3);
    assert.equal(second.code, 0, second.err);
    assert.doesNotMatch(second.out, /Creat/);
    assert.equal(s3.writes().filter((name) => name === 'CreateBucketCommand').length, 1);
    assert.equal(s3.objects.length, 4);
  });

  it('exits 1 and uploads nothing when the bucket cannot be created', async () => {
    const s3 = fakeS3({ failures: { CreateBucketCommand: denied() } });
    const { code, err } = await publish(s3);
    assert.equal(code, 1);
    assert.match(err, /Error: Access denied for CreateBucket/);
    assert.deepEqual(s3.objects, []);
  });

  it('prints warnings to stderr and still publishes', async () => {
    const s3 = fakeS3({ bucket: readyBucket({ versioning: 'Suspended' }) });
    const { code, err } = await publish(s3);
    assert.equal(code, 0);
    assert.match(err, /Warning: Versioning is suspended/);
    assert.equal(s3.objects.length, 2);
  });

  it('--dry-run mentions bucket creation without calling S3', async () => {
    const s3 = fakeS3();
    const { code, out } = await publish(s3, ['--dry-run']);
    assert.equal(code, 0);
    assert.equal(s3.calls.length, 0);
    assert.match(out, /bucket was not checked.*creates it \(private, versioned\)/);
  });
});

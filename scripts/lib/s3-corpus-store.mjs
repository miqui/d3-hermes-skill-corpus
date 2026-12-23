// Shared S3 storage helpers for the Hermes skill corpus.
//
// Everything that talks to S3 takes an injectable client (anything with a
// `send(command)` method), so tests can use aws-sdk-client-mock and the real
// SDK is only constructed by `createS3Client`. Credentials always come from the
// AWS SDK default provider chain and are never read, stored, or logged here.

import { createHash } from 'node:crypto';
import {
  CreateBucketCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  GetPublicAccessBlockCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutBucketVersioningCommand,
  PutObjectCommand,
  PutPublicAccessBlockCommand,
  S3Client,
  waitUntilBucketExists,
} from '@aws-sdk/client-s3';

export const DEFAULT_BUCKET = 'hermes-agent-skill-corpus';
export const DEFAULT_REGION = 'us-east-1';
export const CORPUS_FILE_NAME = 'skills-corpus.json';
export const LATEST_KEY = `latest/${CORPUS_FILE_NAME}`;
export const ARCHIVE_PREFIX = 'archive/';
const PUBLIC_ACCESS_BLOCK = Object.freeze({
  BlockPublicAcls: true,
  IgnorePublicAcls: true,
  BlockPublicPolicy: true,
  RestrictPublicBuckets: true,
});

export class CorpusStoreError extends Error {
  constructor(message, { code = 'CORPUS_STORE_ERROR', cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'CorpusStoreError';
    this.code = code;
  }
}

/** Env var value, treating empty strings (e.g. compose `${VAR:-}`) as unset. */
function envValue(env, name) {
  const value = env?.[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

export function resolveBucket({ flag, env = process.env } = {}) {
  return (flag && flag.trim()) || envValue(env, 'CORPUS_S3_BUCKET') || DEFAULT_BUCKET;
}

export function resolveRegion(env = process.env) {
  return envValue(env, 'AWS_REGION') || DEFAULT_REGION;
}

/** Build a real S3 client. No credentials are passed: the default chain is used. */
export function createS3Client(env = process.env) {
  const config = { region: resolveRegion(env) };
  const endpoint = envValue(env, 'CORPUS_S3_ENDPOINT');
  if (endpoint) {
    config.endpoint = endpoint;
    config.forcePathStyle = true;
  }
  return new S3Client(config);
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

/** `20261221T153000Z` (UTC, second resolution, lexicographically sortable). */
export function formatArchiveTimestamp(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new CorpusStoreError('Clock returned an invalid Date.', { code: 'INVALID_CLOCK' });
  }
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
}

export function archiveKey(date) {
  return `${ARCHIVE_PREFIX}${formatArchiveTimestamp(date)}/${CORPUS_FILE_NAME}`;
}

export function s3Uri(bucket, key) {
  return `s3://${bucket}/${key}`;
}

export const MAX_TREE_DEPTH = 100;
const MAX_REPORTED_PROBLEMS = 10;
const NODE_TYPES = ['root', 'group', 'skill'];

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim() !== '';
const isStringArray = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');

/** Validate one tree node (and its descendants) in the shape src/types.ts calls CorpusNode. */
function collectNodeProblems(node, where, depth, problems) {
  if (!isPlainObject(node)) {
    problems.push(`${where} must be an object`);
    return;
  }
  if (typeof node.id !== 'string') problems.push(`${where}.id must be a string`);
  if (typeof node.name !== 'string') problems.push(`${where}.name must be a string`);
  if (!NODE_TYPES.includes(node.type)) {
    problems.push(`${where}.type must be one of ${NODE_TYPES.join('|')}`);
  }
  if (node.skillId !== undefined && typeof node.skillId !== 'string') {
    problems.push(`${where}.skillId must be a string when present`);
  }
  if (node.children === undefined) return;
  if (!Array.isArray(node.children)) {
    problems.push(`${where}.children must be an array when present`);
    return;
  }
  if (depth >= MAX_TREE_DEPTH) {
    if (node.children.length > 0) {
      problems.push(`${where}.children exceeds the maximum tree depth of ${MAX_TREE_DEPTH}`);
    }
    return;
  }
  node.children.forEach((child, index) =>
    collectNodeProblems(child, `${where}.children[${index}]`, depth + 1, problems),
  );
}

/** Everything the explorer (src/App.tsx, src/components/*) dereferences, as a list of problems. */
function collectCorpusProblems(corpus) {
  const problems = [];
  if (!isPlainObject(corpus)) return ['top-level value must be a JSON object'];

  if (!Array.isArray(corpus.skills)) {
    problems.push('"skills" must be an array');
  } else {
    const seenIds = new Map();
    corpus.skills.forEach((skill, index) => {
      const where = `skills[${index}]`;
      if (!isPlainObject(skill)) {
        problems.push(`${where} must be an object`);
        return;
      }
      for (const field of ['id', 'name', 'slug', 'path']) {
        if (!isNonEmptyString(skill[field])) problems.push(`${where}.${field} must be a non-empty string`);
      }
      // The explorer dereferences these unconditionally (tags spread, .join, .map); the generator always emits them.
      for (const field of ['tags', 'relatedSkills', 'categoryPath']) {
        if (!isStringArray(skill[field])) problems.push(`${where}.${field} must be an array of strings`);
      }
      // Rendered as text or markdown (missing is safe, but a non-string would break rendering).
      for (const field of ['description', 'author', 'version', 'summary', 'skillFile', 'bodyMarkdown']) {
        if (skill[field] !== undefined && typeof skill[field] !== 'string') {
          problems.push(`${where}.${field} must be a string when present`);
        }
      }
      if (isNonEmptyString(skill.id)) {
        if (seenIds.has(skill.id)) {
          problems.push(`${where}.id duplicates skills[${seenIds.get(skill.id)}].id (${JSON.stringify(skill.id)})`);
        } else {
          seenIds.set(skill.id, index);
        }
      }
    });
  }

  if (!isPlainObject(corpus.tree)) {
    problems.push('"tree" must be an object');
  } else {
    collectNodeProblems(corpus.tree, 'tree', 0, problems);
  }

  // Rendered directly by the explorer header: missing is safe, an object would crash React.
  if (corpus.sourceRoot !== undefined && typeof corpus.sourceRoot !== 'string') {
    problems.push('"sourceRoot" must be a string when present');
  }

  if (!isPlainObject(corpus.stats)) {
    problems.push('"stats" must be an object');
  } else {
    if (Array.isArray(corpus.skills) && corpus.stats.skillCount !== corpus.skills.length) {
      problems.push(
        `stats.skillCount (${JSON.stringify(corpus.stats.skillCount)}) does not match skills.length (${corpus.skills.length})`,
      );
    }
    for (const field of ['nodeCount', 'maxDepth']) {
      if (corpus.stats[field] !== undefined && typeof corpus.stats[field] !== 'number') {
        problems.push(`stats.${field} must be a number when present`);
      }
    }
  }
  return problems;
}

/**
 * Validate corpus JSON text/bytes. Returns { corpus, skillCount, generatedAt }
 * or throws CorpusStoreError listing everything that is wrong.
 */
export function validateCorpus(body, label = 'corpus') {
  const text = Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
  let corpus;
  try {
    corpus = JSON.parse(text);
  } catch (error) {
    throw new CorpusStoreError(`${label} is not valid JSON: ${error.message}`, {
      code: 'INVALID_CORPUS',
    });
  }

  const problems = collectCorpusProblems(corpus);
  if (problems.length > 0) {
    const shown = problems.slice(0, MAX_REPORTED_PROBLEMS);
    const more = problems.length - shown.length;
    throw new CorpusStoreError(`${label} failed validation: ${shown.join('; ')}${more > 0 ? `; ...and ${more} more` : ''}.`, {
      code: 'INVALID_CORPUS',
    });
  }

  return {
    corpus,
    skillCount: corpus.skills.length,
    generatedAt: typeof corpus.generatedAt === 'string' ? corpus.generatedAt : 'unknown',
  };
}

/** Pure description of what a publish would upload (used by --dry-run too). */
export function planPublish({ body, now = () => new Date(), archive = true }) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const { skillCount, generatedAt } = validateCorpus(bytes);
  const sha256 = sha256Hex(bytes);
  const keys = [];
  if (archive) keys.push(archiveKey(now()));
  keys.push(LATEST_KEY);
  return {
    keys,
    bytes: bytes.length,
    sha256,
    skillCount,
    generatedAt,
    metadata: {
      sha256,
      'skill-count': String(skillCount),
      'generated-at': generatedAt,
    },
  };
}

/** Turn an SDK error into an actionable CorpusStoreError (never includes credentials). */
export function describeS3Error(error, { bucket, key, region, action = 'S3 request' } = {}) {
  if (error instanceof CorpusStoreError) return error;
  const name = error?.name || error?.Code || 'Error';
  const status = error?.$metadata?.httpStatusCode;
  const target = key ? s3Uri(bucket, key) : `s3://${bucket}`;
  const make = (message, code) => new CorpusStoreError(message, { code, cause: error });

  // A 404 without a key is about the bucket itself (HEAD responses carry no error code, only a status).
  if (name === 'NoSuchBucket' || (!key && name === 'NotFound')) {
    return make(
      `Bucket "${bucket}" does not exist (or is in another region than ${region || DEFAULT_REGION}). ` +
        'Run "npm run corpus:publish" to create it, or point at another one with --bucket / CORPUS_S3_BUCKET.',
      'NO_SUCH_BUCKET',
    );
  }
  if (name === 'BucketAlreadyExists') {
    return make(
      `Bucket name "${bucket}" is already taken by another AWS account. ` +
        'Choose a different name with --bucket / CORPUS_S3_BUCKET.',
      'BUCKET_NAME_TAKEN',
    );
  }
  if (name === 'NoSuchKey' || name === 'NotFound' || status === 404) {
    return make(
      `Object not found: ${target}. Run "npm run corpus:publish" first, or check --bucket / --key.`,
      'NOT_FOUND',
    );
  }
  if (
    name === 'CredentialsProviderError' ||
    /could not load credentials|credential is missing|missing credentials/i.test(error?.message || '')
  ) {
    return make(
      'No AWS credentials found. Configure the default credential chain: set AWS_PROFILE (e.g. after ' +
        '"aws sso login"), or AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY[/AWS_SESSION_TOKEN], or run on a role.',
      'NO_CREDENTIALS',
    );
  }
  if (
    ['InvalidAccessKeyId', 'SignatureDoesNotMatch', 'ExpiredToken', 'InvalidToken', 'TokenRefreshRequired'].includes(name)
  ) {
    return make(
      `AWS rejected the supplied credentials (${name}). They may be wrong or expired; refresh them and retry.`,
      'BAD_CREDENTIALS',
    );
  }
  if (name === 'AccessDenied' || name === 'Forbidden' || status === 403) {
    return make(
      `Access denied for ${action} on ${target}. The IAM principal needs the permissions listed in ` +
        'README "S3 corpus storage".',
      'ACCESS_DENIED',
    );
  }
  if (name === 'PermanentRedirect' || status === 301) {
    return make(
      `Bucket "${bucket}" lives in a different region than ${region || DEFAULT_REGION}. Set AWS_REGION to the bucket's region.`,
      'WRONG_REGION',
    );
  }
  return make(`${action} failed for ${target}: ${name}: ${error?.message || 'unknown error'}`, 'S3_ERROR');
}

/** Reject as soon as `signal` aborts, even if `promise` never settles. */
function abortable(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('Aborted'));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

async function readBodyBytes(body) {
  if (!body) return Buffer.alloc(0);
  if (typeof body.transformToByteArray === 'function') {
    return Buffer.from(await body.transformToByteArray());
  }
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) return Buffer.from(body);
  if (typeof body === 'string') return Buffer.from(body);
  const chunks = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/**
 * Store bound to a client + bucket.
 * @param {{ client: { send: Function }, bucket?: string, region?: string, now?: () => Date }} options
 */
export function createCorpusStore({ client, bucket = DEFAULT_BUCKET, region, now = () => new Date() }) {
  if (!client || typeof client.send !== 'function') {
    throw new CorpusStoreError('createCorpusStore requires an S3 client with a send() method.');
  }

  async function send(command, key, action, signal) {
    try {
      return await (signal ? client.send(command, { abortSignal: signal }) : client.send(command));
    } catch (error) {
      throw describeS3Error(error, { bucket, key, region, action });
    }
  }

  /** Bucket-level call; errors are described against the bucket rather than an object. */
  const sendBucket = (command, action) => send(command, undefined, action);

  /**
   * Run an optional setup step. Missing permissions, or an S3-compatible server
   * without the feature, become a warning; every other error is thrown.
   */
  async function attempt(run, report, consequence) {
    try {
      return { ok: true, value: await run() };
    } catch (error) {
      const unsupported = error.cause?.name === 'NotImplemented' || error.cause?.$metadata?.httpStatusCode === 501;
      if (error.code !== 'ACCESS_DENIED' && !unsupported) throw error;
      report('warning', `${consequence} ${error.message}`);
      return { ok: false };
    }
  }

  /** @returns {Promise<'exists'|'missing'|'unknown'>} */
  async function checkBucket(report) {
    try {
      await sendBucket(new HeadBucketCommand({ Bucket: bucket }), 'HeadBucket');
      return 'exists';
    } catch (error) {
      if (error.code === 'NO_SUCH_BUCKET' || error.cause?.$metadata?.httpStatusCode === 404) return 'missing';
      // HEAD errors have no body, so 400/403 cannot be told apart (no s3:ListBucket, expired token,
      // someone else's bucket). Say so and carry on: the upload itself fails with the real reason.
      const status = error.cause?.$metadata?.httpStatusCode;
      if (error.code === 'ACCESS_DENIED' || status === 400) {
        report('warning', `Could not check bucket "${bucket}", so its setup was skipped. ${error.message}`);
        return 'unknown';
      }
      throw error;
    }
  }

  /** @returns {Promise<boolean>} true if this call created the bucket */
  async function createBucket(report) {
    const targetRegion = region || DEFAULT_REGION;
    const input = { Bucket: bucket };
    // us-east-1 is the API default and is rejected as an explicit LocationConstraint.
    if (targetRegion !== 'us-east-1') {
      input.CreateBucketConfiguration = { LocationConstraint: targetRegion };
    }
    report('info', `Bucket "${bucket}" does not exist. Creating it in ${targetRegion}...`);
    try {
      await sendBucket(new CreateBucketCommand(input), 'CreateBucket');
    } catch (error) {
      if (error.cause?.name !== 'BucketAlreadyOwnedByYou') throw error;
      report('info', `Bucket "${bucket}" was created by another run in the meantime; using it.`);
      return false;
    }
    report('info', `Created bucket "${bucket}" in ${targetRegion}.`);
    try {
      await waitUntilBucketExists({ client, maxWaitTime: 60 }, { Bucket: bucket });
    } catch (error) {
      throw new CorpusStoreError(
        `Bucket "${bucket}" was created but is not reachable yet. Run the command again to finish the setup.`,
        { code: 'BUCKET_NOT_READY', cause: error },
      );
    }
    return true;
  }

  async function ensurePublicAccessBlocked(created, report) {
    const { ok, value: blocked } = await attempt(
      async () => {
        try {
          const response = await sendBucket(new GetPublicAccessBlockCommand({ Bucket: bucket }), 'GetPublicAccessBlock');
          const current = response.PublicAccessBlockConfiguration || {};
          return Object.keys(PUBLIC_ACCESS_BLOCK).every((setting) => current[setting] === true);
        } catch (error) {
          if (error.cause?.name === 'NoSuchPublicAccessBlockConfiguration') return false;
          throw error;
        }
      },
      report,
      `Could not confirm that bucket "${bucket}" blocks public access.`,
    );
    if (!ok || blocked) return;
    if (!created) {
      // Something else may rely on this bucket being public, so never change it behind the user's back.
      // (AWS blocks public access at creation, so a half-finished run cannot leave a bucket open.)
      report(
        'warning',
        `Bucket "${bucket}" does not block all public access. It already existed, so this was left unchanged. ` +
          'The corpus contains full skill text: check that the bucket is private.',
      );
      return;
    }
    const result = await attempt(
      () =>
        sendBucket(
          new PutPublicAccessBlockCommand({
            Bucket: bucket,
            PublicAccessBlockConfiguration: { ...PUBLIC_ACCESS_BLOCK },
          }),
          'PutPublicAccessBlock',
        ),
      report,
      `Could not block public access on bucket "${bucket}".`,
    );
    if (result.ok) report('info', `Blocked public access on bucket "${bucket}".`);
  }

  async function ensureVersioning(report) {
    const { ok, value: status } = await attempt(
      async () =>
        (await sendBucket(new GetBucketVersioningCommand({ Bucket: bucket }), 'GetBucketVersioning')).Status,
      report,
      `Could not check versioning on bucket "${bucket}".`,
    );
    if (!ok || status === 'Enabled') return;
    if (status === 'Suspended') {
      // Suspended means someone turned it off on purpose; a never-configured bucket has no status.
      report('warning', `Versioning is suspended on bucket "${bucket}"; left unchanged. Overwritten copies of ${LATEST_KEY} may not be recoverable.`);
      return;
    }
    const result = await attempt(
      () =>
        sendBucket(
          new PutBucketVersioningCommand({ Bucket: bucket, VersioningConfiguration: { Status: 'Enabled' } }),
          'PutBucketVersioning',
        ),
      report,
      `Could not enable versioning on bucket "${bucket}".`,
    );
    if (result.ok) report('info', `Enabled versioning on bucket "${bucket}".`);
  }

  /**
   * Make sure the bucket exists and is set up. Idempotent: each run compares the
   * current state with the wanted one and changes only what is missing, so a run
   * that failed halfway is completed by the next one. A bucket that is already
   * set up gets read-only calls and no output.
   * @param {(level: 'info'|'warning', message: string) => void} report called as each
   *   change or skipped step happens, so nothing is lost if a later step throws
   * @returns {Promise<{ created: boolean }>}
   */
  async function ensureBucket(report) {
    const state = await checkBucket(report);
    if (state === 'unknown') return { created: false };
    const created = state === 'missing' && (await createBucket(report));
    await ensurePublicAccessBlocked(created, report);
    await ensureVersioning(report);
    return { created };
  }

  async function putObject(key, bytes, metadata) {
    await send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: bytes,
        ContentType: 'application/json',
        ServerSideEncryption: 'AES256',
        Metadata: metadata,
      }),
      key,
      'PutObject',
    );
    return { key, uri: s3Uri(bucket, key) };
  }

  /**
   * Validate then upload the corpus. The immutable archive copy is written
   * first so `latest/` never points at content that has no history entry.
   */
  async function publish({ body, archive = true }) {
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const plan = planPublish({ body: bytes, now, archive });
    const uploaded = [];
    for (const key of plan.keys) {
      uploaded.push(await putObject(key, bytes, plan.metadata));
    }
    return { ...plan, bucket, uploaded };
  }

  async function head(key = LATEST_KEY) {
    const response = await send(new HeadObjectCommand({ Bucket: bucket, Key: key }), key, 'HeadObject');
    return {
      key,
      uri: s3Uri(bucket, key),
      metadata: response.Metadata || {},
      contentLength: response.ContentLength,
      lastModified: response.LastModified,
    };
  }

  /**
   * Download an object; verifies sha256 against object metadata when present.
   * An optional `signal` aborts both the request and the body read.
   */
  async function getObject(key = LATEST_KEY, { signal } = {}) {
    const response = await send(new GetObjectCommand({ Bucket: bucket, Key: key }), key, 'GetObject', signal);
    const body = await abortable(readBodyBytes(response.Body), signal);
    const sha256 = sha256Hex(body);
    const metadata = response.Metadata || {};
    const expected = metadata.sha256;
    if (expected && expected.toLowerCase() !== sha256) {
      throw new CorpusStoreError(
        `Checksum mismatch for ${s3Uri(bucket, key)}: metadata sha256 ${expected} but downloaded body is ${sha256}. ` +
          'The object may be corrupt or was modified after upload; refusing to use it.',
        { code: 'CHECKSUM_MISMATCH' },
      );
    }
    return {
      key,
      uri: s3Uri(bucket, key),
      body,
      sha256,
      checksumVerified: Boolean(expected),
      metadata,
      lastModified: response.LastModified,
    };
  }

  const fetchLatest = (options) => getObject(LATEST_KEY, options);

  return { bucket, ensureBucket, publish, head, getObject, fetchLatest };
}

// Shared S3 storage helpers for the Hermes skill corpus.
//
// Everything that talks to S3 takes an injectable client (anything with a
// `send(command)` method), so tests can use aws-sdk-client-mock and the real
// SDK is only constructed by `createS3Client`. Credentials always come from the
// AWS SDK default provider chain and are never read, stored, or logged here.

import { createHash } from 'node:crypto';
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

export const DEFAULT_BUCKET = 'hermes-agent-skill-corpus';
export const DEFAULT_REGION = 'us-east-1';
export const CORPUS_FILE_NAME = 'skills-corpus.json';
export const LATEST_KEY = `latest/${CORPUS_FILE_NAME}`;
export const ARCHIVE_PREFIX = 'archive/';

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

  const problems = [];
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!isObject(corpus)) {
    problems.push('top-level value must be a JSON object');
  } else {
    if (!Array.isArray(corpus.skills)) problems.push('"skills" must be an array');
    if (!isObject(corpus.tree)) problems.push('"tree" must be an object');
    if (!isObject(corpus.stats)) {
      problems.push('"stats" must be an object');
    } else if (Array.isArray(corpus.skills) && corpus.stats.skillCount !== corpus.skills.length) {
      problems.push(
        `stats.skillCount (${JSON.stringify(corpus.stats.skillCount)}) does not match skills.length (${corpus.skills.length})`,
      );
    }
  }
  if (problems.length > 0) {
    throw new CorpusStoreError(`${label} failed validation: ${problems.join('; ')}.`, {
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

  if (name === 'NoSuchBucket') {
    return make(
      `Bucket "${bucket}" does not exist (or is in another region than ${region || DEFAULT_REGION}). ` +
        'Create it (see README "S3 corpus storage") or point at another one with --bucket / CORPUS_S3_BUCKET.',
      'NO_SUCH_BUCKET',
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
        'README "S3 corpus storage" (s3:PutObject / s3:GetObject / s3:ListBucket).',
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

  async function send(command, key, action) {
    try {
      return await client.send(command);
    } catch (error) {
      throw describeS3Error(error, { bucket, key, region, action });
    }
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

  /** Download an object; verifies sha256 against object metadata when present. */
  async function getObject(key = LATEST_KEY) {
    const response = await send(new GetObjectCommand({ Bucket: bucket, Key: key }), key, 'GetObject');
    const body = await readBodyBytes(response.Body);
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

  const fetchLatest = () => getObject(LATEST_KEY);

  return { bucket, publish, head, getObject, fetchLatest };
}

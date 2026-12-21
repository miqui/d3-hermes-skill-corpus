// Express handler that serves the corpus JSON from S3 with a short in-memory cache.
// Importing this module never starts a server or touches S3.

import fs from 'node:fs/promises';

export const DEFAULT_TTL_SECONDS = 60;

export function parseTtlMs(value, defaultSeconds = DEFAULT_TTL_SECONDS) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return defaultSeconds * 1000;
  }
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : defaultSeconds * 1000;
}

export const DEFAULT_TIMEOUT_MS = 10_000;

/** Positive milliseconds from env (empty/invalid/non-positive => default). */
export function parseTimeoutMs(value, defaultMs = DEFAULT_TIMEOUT_MS) {
  if (value === undefined || value === null || String(value).trim() === '') return defaultMs;
  const ms = Number(value);
  return Number.isFinite(ms) && ms > 0 ? ms : defaultMs;
}

export class CorpusTimeoutError extends Error {
  constructor(timeoutMs) {
    super(`S3 corpus fetch timed out after ${timeoutMs}ms`);
    this.name = 'CorpusTimeoutError';
  }
}

/**
 * Run `run(signal)` under a deadline covering the whole operation (including
 * body consumption). On expiry the signal is aborted and the result rejects
 * with CorpusTimeoutError even if `run` ignores the signal and never settles.
 * The timer is always cleared once the result settles.
 */
function withDeadline(run, timeoutMs, setTimeoutFn, clearTimeoutFn) {
  const controller = new AbortController();
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeoutFn(() => {
      const error = new CorpusTimeoutError(timeoutMs);
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });
  const work = (async () => run(controller.signal))();
  work.catch(() => {}); // a late failure after the deadline must not be unhandled
  return Promise.race([work, expired]).finally(() => clearTimeoutFn(timer));
}

/**
 * @param {object} options
 * @param {{ fetchLatest: (options?: { signal?: AbortSignal }) => Promise<{ body: Buffer|string }> }} options.store
 * @param {number} [options.ttlMs] cache lifetime; 0 disables caching
 * @param {number} [options.timeoutMs] deadline for the whole S3 fetch incl. body read (default 10000)
 * @param {() => number} [options.now] millisecond clock (injectable)
 * @param {string} [options.fallbackLocalPath] local file served when S3 fails
 * @param {typeof setTimeout} [options.setTimeoutFn] injectable timer (tests)
 * @param {typeof clearTimeout} [options.clearTimeoutFn] injectable timer clear (tests)
 */
export function createCorpusRouteHandler({
  store,
  ttlMs = DEFAULT_TTL_SECONDS * 1000,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = Date.now,
  fallbackLocalPath,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
}) {
  let cached = null; // { body, expiresAt }
  let inflight = null;
  const deadlineMs = parseTimeoutMs(timeoutMs);

  async function load(signal) {
    const { body } = await store.fetchLatest({ signal });
    return Buffer.isBuffer(body) ? body : Buffer.from(body);
  }

  async function getFromS3() {
    if (cached && now() < cached.expiresAt) return { body: cached.body, source: 's3-cache' };
    if (!inflight) {
      const request = withDeadline(load, deadlineMs, setTimeoutFn, clearTimeoutFn).finally(() => {
        // Always release the shared promise (success, failure or timeout) so later requests retry.
        if (inflight === request) inflight = null;
      });
      inflight = request;
    }
    const body = await inflight;
    if (ttlMs > 0) cached = { body, expiresAt: now() + ttlMs };
    return { body, source: 's3' };
  }

  function send(res, body, source) {
    res.set({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Corpus-Source': source,
    });
    res.status(200).send(body);
  }

  return async function corpusRoute(_req, res) {
    try {
      const { body, source } = await getFromS3();
      send(res, body, source);
      return;
    } catch (error) {
      const reason = error?.message || 'unknown error';
      console.error(`[corpus] S3 fetch failed: ${reason}`);
      if (fallbackLocalPath) {
        try {
          send(res, await fs.readFile(fallbackLocalPath), 'local-fallback');
          return;
        } catch (fallbackError) {
          console.error(`[corpus] local fallback failed: ${fallbackError.message}`);
        }
      }
      res.status(502).json({ error: 'Failed to load corpus from S3', detail: reason });
    }
  };
}

/**
 * Build the handler from environment variables (CORPUS_CACHE_TTL_SECONDS,
 * CORPUS_S3_FALLBACK_LOCAL, bucket/region/endpoint via the store module).
 * The AWS SDK is imported lazily so the default (static) mode never loads it.
 */
export async function createCorpusRouteFromEnv(env, { localPath }) {
  const { createCorpusStore, createS3Client, resolveBucket, resolveRegion } = await import(
    '../scripts/lib/s3-corpus-store.mjs'
  );
  const bucket = resolveBucket({ env });
  const store = createCorpusStore({ client: createS3Client(env), bucket, region: resolveRegion(env) });
  const fallback = String(env.CORPUS_S3_FALLBACK_LOCAL || '').toLowerCase() === 'true';
  return createCorpusRouteHandler({
    store,
    ttlMs: parseTtlMs(env.CORPUS_CACHE_TTL_SECONDS),
    timeoutMs: parseTimeoutMs(env.CORPUS_S3_TIMEOUT_MS),
    fallbackLocalPath: fallback ? localPath : undefined,
  });
}

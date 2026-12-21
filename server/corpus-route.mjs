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

/**
 * @param {object} options
 * @param {{ fetchLatest: () => Promise<{ body: Buffer|string }> }} options.store
 * @param {number} [options.ttlMs] cache lifetime; 0 disables caching
 * @param {() => number} [options.now] millisecond clock (injectable)
 * @param {string} [options.fallbackLocalPath] local file served when S3 fails
 */
export function createCorpusRouteHandler({ store, ttlMs = DEFAULT_TTL_SECONDS * 1000, now = Date.now, fallbackLocalPath }) {
  let cached = null; // { body, expiresAt }
  let inflight = null;

  async function load() {
    const { body } = await store.fetchLatest();
    return Buffer.isBuffer(body) ? body : Buffer.from(body);
  }

  async function getFromS3() {
    if (cached && now() < cached.expiresAt) return { body: cached.body, source: 's3-cache' };
    inflight ??= load().finally(() => {
      inflight = null;
    });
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
    fallbackLocalPath: fallback ? localPath : undefined,
  });
}

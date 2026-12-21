import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import express from 'express';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { createCorpusStore, sha256Hex } from '../scripts/lib/s3-corpus-store.mjs';
import { createCorpusRouteHandler, parseTtlMs } from '../server/corpus-route.mjs';
import { awsError, makeTempDir, sdkBody } from './helpers.mjs';

const ROUTE = '/data/skills-corpus.json';
const s3Corpus = JSON.stringify({ from: 's3' });
const localCorpus = JSON.stringify({ from: 'local' });

let dir;
let servers = [];
let silenced;

before(async () => {
  dir = await makeTempDir();
  await fs.mkdir(path.join(dir, 'data'));
  await fs.writeFile(path.join(dir, 'data', 'skills-corpus.json'), localCorpus);
});
after(() => fs.rm(dir, { recursive: true, force: true }));
beforeEach(() => {
  silenced = console.error;
  console.error = () => {}; // handler logs S3 failures; keep test output clean
});
afterEach(async () => {
  console.error = silenced;
  await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
  servers = [];
});

/** Fake store that counts calls and can be told to fail. */
function fakeStore(body = s3Corpus) {
  const store = {
    calls: 0,
    failWith: null,
    async fetchLatest() {
      store.calls += 1;
      if (store.failWith) throw store.failWith;
      return { body: Buffer.from(body) };
    },
  };
  return store;
}

/** Mirrors server.mjs: S3 route first, then static /data. */
async function start(handler) {
  const app = express();
  app.get(ROUTE, handler);
  app.use('/data', express.static(path.join(dir, 'data')));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}${ROUTE}`;
}

describe('createCorpusRouteHandler', () => {
  it('serves S3 content as application/json, taking precedence over the static file', async () => {
    const store = fakeStore();
    const url = await start(createCorpusRouteHandler({ store, ttlMs: 60_000 }));
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/json/);
    assert.equal(response.headers.get('x-corpus-source'), 's3');
    assert.equal(await response.text(), s3Corpus);
  });

  it('caches within the TTL (hit) and refetches after it expires (miss)', async () => {
    const store = fakeStore();
    let clock = 1_000_000;
    const url = await start(createCorpusRouteHandler({ store, ttlMs: 60_000, now: () => clock }));

    const first = await fetch(url);
    assert.equal(first.headers.get('x-corpus-source'), 's3');
    assert.equal(store.calls, 1);

    clock += 59_999; // still fresh
    const second = await fetch(url);
    assert.equal(second.headers.get('x-corpus-source'), 's3-cache');
    assert.equal(await second.text(), s3Corpus);
    assert.equal(store.calls, 1);

    clock += 1; // exactly at expiry => miss
    const third = await fetch(url);
    assert.equal(third.headers.get('x-corpus-source'), 's3');
    assert.equal(store.calls, 2);
  });

  it('ttlMs=0 disables caching', async () => {
    const store = fakeStore();
    const url = await start(createCorpusRouteHandler({ store, ttlMs: 0, now: () => 5 }));
    await fetch(url);
    await fetch(url);
    assert.equal(store.calls, 2);
  });

  it('returns 502 JSON when S3 fails and no fallback is configured', async () => {
    const store = fakeStore();
    store.failWith = new Error('S3 exploded');
    const url = await start(createCorpusRouteHandler({ store }));
    const response = await fetch(url);
    assert.equal(response.status, 502);
    assert.match(response.headers.get('content-type'), /^application\/json/);
    const json = await response.json();
    assert.equal(json.error, 'Failed to load corpus from S3');
    assert.match(json.detail, /S3 exploded/);
  });

  it('does not cache failures', async () => {
    const store = fakeStore();
    store.failWith = new Error('flaky');
    const url = await start(createCorpusRouteHandler({ store, ttlMs: 60_000, now: () => 1 }));
    assert.equal((await fetch(url)).status, 502);
    store.failWith = null;
    const ok = await fetch(url);
    assert.equal(ok.status, 200);
    assert.equal(store.calls, 2);
  });

  it('falls back to the local file when fallbackLocalPath is set', async () => {
    const store = fakeStore();
    store.failWith = new Error('S3 down');
    const url = await start(
      createCorpusRouteHandler({ store, fallbackLocalPath: path.join(dir, 'data', 'skills-corpus.json') }),
    );
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-corpus-source'), 'local-fallback');
    assert.equal(await response.text(), localCorpus);
  });

  it('returns 502 if both S3 and the fallback file fail', async () => {
    const store = fakeStore();
    store.failWith = new Error('S3 down');
    const url = await start(
      createCorpusRouteHandler({ store, fallbackLocalPath: path.join(dir, 'missing.json') }),
    );
    assert.equal((await fetch(url)).status, 502);
  });

  it('coalesces concurrent cache misses into one S3 request', async () => {
    const store = fakeStore();
    const url = await start(createCorpusRouteHandler({ store, ttlMs: 60_000 }));
    await Promise.all([fetch(url), fetch(url), fetch(url)]);
    assert.equal(store.calls, 1);
  });

  it('works with the real store over a mocked S3 client (GetObject + checksum)', async () => {
    const s3Mock = mockClient(S3Client);
    try {
      const body = Buffer.from(s3Corpus);
      s3Mock.on(GetObjectCommand).resolves({ Body: sdkBody(body), Metadata: { sha256: sha256Hex(body) } });
      const store = createCorpusStore({ client: new S3Client({ region: 'us-east-1' }), bucket: 'b' });
      const url = await start(createCorpusRouteHandler({ store }));
      assert.equal(await (await fetch(url)).text(), s3Corpus);
      assert.deepEqual(s3Mock.commandCalls(GetObjectCommand)[0].args[0].input, {
        Bucket: 'b',
        Key: 'latest/skills-corpus.json',
      });

      // S3 error through the real store → 502
      s3Mock.reset();
      s3Mock.on(GetObjectCommand).rejects(awsError('AccessDenied', 'denied', 403));
      const failing = createCorpusStore({ client: new S3Client({ region: 'us-east-1' }), bucket: 'b' });
      const failUrl = await start(createCorpusRouteHandler({ store: failing }));
      const response = await fetch(failUrl);
      assert.equal(response.status, 502);
      assert.match((await response.json()).detail, /Access denied/);
    } finally {
      s3Mock.restore();
    }
  });
});

describe('parseTtlMs', () => {
  it('defaults to 60s and parses valid values', () => {
    assert.equal(parseTtlMs(undefined), 60_000);
    assert.equal(parseTtlMs(''), 60_000);
    assert.equal(parseTtlMs('5'), 5_000);
    assert.equal(parseTtlMs('0'), 0);
    assert.equal(parseTtlMs('abc'), 60_000);
    assert.equal(parseTtlMs('-3'), 60_000);
  });
});

describe('default (static) mode', () => {
  it('without the S3 route, /data is served from the static file exactly as before', async () => {
    const app = express();
    app.use('/data', express.static(path.join(dir, 'data')));
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    servers.push(server);
    const response = await fetch(`http://127.0.0.1:${server.address().port}${ROUTE}`);
    assert.equal(await response.text(), localCorpus);
  });
});

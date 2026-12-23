import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCorpusRouteFromEnv } from './server/corpus-route.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const distPath = path.join(__dirname, 'dist');
const dataPath = path.join(__dirname, 'data');
const port = Number(process.env.PORT || 4173);

// Opt-in: serve the corpus from S3 (registered before the static /data mount).
if (process.env.CORPUS_SOURCE === 's3') {
  app.get(
    '/data/skills-corpus.json',
    await createCorpusRouteFromEnv(process.env, { localPath: path.join(dataPath, 'skills-corpus.json') }),
  );
  console.log('Serving /data/skills-corpus.json from S3 (CORPUS_SOURCE=s3)');
}

app.use('/data', express.static(dataPath));
app.use(express.static(distPath));

app.get('*', (_req, res) => {
  res.sendFile(path.join(distPath, 'index.html'));
});

app.listen(port, '0.0.0.0', () => {
  console.log(`Hermes Skill Corpus Explorer listening on http://0.0.0.0:${port}`);
});

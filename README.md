# d3-hermes-skill-corpus

<img width="1893" height="839" alt="Screenshot 2026-07-31 151447" src="https://github.com/user-attachments/assets/2696f9df-10a6-4a96-a134-910473464a2e" />

Phase 1 local-only MVP for exploring the Hermes skill corpus as an interactive D3 hierarchy.

## What this is

- Loads Hermes skills from `~/.hermes/skills`
- Generates an app-consumable JSON corpus into `data/skills-corpus.json`
- Shows the corpus as a collapsible tree table, with what each Hermes profile has installed and used, next to a details panel
- Supports search/filter by skill name or tag
- Highlights related skills in the tree when a skill is selected
- Draws related and overlapping skills across categories in the "Skill links" view (radial edge bundling)
- Shows how well each skill matches each Hermes profile's role in the "Profile fit" view (matrix heatmap)
- Draws the same fit as a "Constellation" (which skills belong to one profile, which are shared) and as "Fit lanes" (the best skills for each profile)
- Lists merge candidates: pairs of skills that look alike, to help avoid skill sprawl
- Shows a markdown preview for the selected skill body
- Runs locally with Vite during development
- Runs in Docker for a self-contained local preview

## Stack

- React + TypeScript + Vite
- D3 hierarchy/tree layout
- Tiny Node corpus-generation script (`scripts/generate-corpus.mjs`)
- Express static server for Docker/runtime preview
- `marked` for lightweight markdown rendering

## Project structure

```text
.
├── .env.example                  # optional S3 / AWS settings (placeholders only)
├── .github/workflows/ci.yml      # PR + main: npm ci, npm test, npm run build
├── compose.yaml
├── data/skills-corpus.json
├── Dockerfile
├── scripts/
│   ├── generate-corpus.mjs
│   ├── publish-corpus.mjs        # upload corpus to S3 (latest/ + archive/)
│   ├── pull-corpus.mjs           # download corpus from S3
│   └── lib/
│       ├── atomic-write.mjs
│       └── s3-corpus-store.mjs   # shared S3 store (injectable client)
├── server/corpus-route.mjs       # optional S3-backed /data/skills-corpus.json handler
├── server.mjs
├── src/
│   ├── components/
│   ├── lib/
│   ├── App.tsx
│   ├── main.tsx
│   ├── styles.css
│   └── types.ts
├── test/                         # node:test + aws-sdk-client-mock
└── README.md
```

## Prerequisites

- Node.js 22+
- npm
- Hermes skill corpus available at `~/.hermes/skills`
- Docker Desktop or equivalent if you want the containerized run

## Generate the corpus

From the repo root:

```bash
npm install
npm run corpus:generate
```

Optional custom paths:

```bash
npm run corpus:generate -- --source ~/.hermes/skills --output data/skills-corpus.json
```

The generated JSON includes:

- hierarchy tree nodes for D3
- flattened skill metadata list
- tags and related-skill references
- markdown body content for preview rendering
- corpus stats such as total skills and max depth

## Run locally

Development mode:

```bash
npm run corpus:generate
npm run dev
```

Then open `http://localhost:5173`.

### Explorer usage notes

- Use the search box to filter the tree by skill name or tag.
- The tree keeps matching folders/ancestors visible so filtered results stay navigable.
- Selecting a skill highlights its related skills in the hierarchy.
- The details panel includes both metadata and a rendered markdown preview of the skill body.
- Related skill pills in the details panel can be clicked to jump directly to those skills when they resolve in the corpus.

### Tree table

Every folder and skill, with a column for each Hermes profile. It answers what each profile has, what it really uses, and which skills nobody has installed.

- A skill shows its [marker](#installed-disabled-and-used-markers) and its number of uses in each profile. A folder shows how many of the installed skills were used, such as "26 of 42", or only "42 installed" while it is too early to judge.
- Click a column name to sort by it. Sorting stays inside each folder. A profile's column puts its most used skills first, then the ones it has installed.
- **Show** lists only the skills with one status. With all profiles together, a skill that any profile uses counts as used; choose one profile to filter by its own status. "Mark skills in" chooses the profiles: one, all of them, or none for a plain tree.
- The bar under **Uses** is the share of all uses in the table. Totals follow the search, not the **Show** filter.

### Zoomable sunburst

- Click a folder, in the chart or in the list beside it, to open it. Its skills then fill the whole circle. Click the centre or a name in the path above the chart to go back up.
- A name is drawn only where it fits, shortened if need be: about 100 skills in one folder on a large window, fewer on a small one. With more, scroll to zoom in until the names appear, or use the list, which always has every item. Hovering one highlights the other.
- The open folder is kept while you search, resize the window or look at another view. If a search hides it, the nearest folder that still has matches is shown until you clear the search.

### Finding skills to merge

- **Skill links** view: each skill is a dot on the ring, grouped by category. Switch between declared related skills and detected overlaps. Orange curves cross categories, blue ones stay inside one, and hollow dots have no links. Hover to preview, click to select, scroll to zoom in on names.
- **Merge candidates** list (below every view): pairs that score at least 50% on either measure. *Metadata match* compares name, tags and description; *Text match* is the share of five-word phrases the two skill bodies have in common. Search narrows the list to pairs that involve a matching skill.

Overlaps are suggestions to review, not proof of duplication. They are computed in the browser by a background worker when the corpus loads (`src/lib/skillRelations.mjs`); the corpus file is never modified, so this works with any corpus, including one served from S3.

### Choosing skills for a profile

The **Profile fit** view is a grid of skills (rows, grouped by category) and Hermes profiles (columns). Each cell has a fit score from 0 to 100, and a darker cell is a stronger fit: the skill's name, category, tags and description share more distinctive words with that profile's role description. Scores rarely pass 60, so the colour scale stops there. Hover a cell to see the matching words.

- Click a category to open it. Its own cells show the score of its best skill; hover one to see which skill that is and how many are a medium or strong fit.
- Click a profile name to get a ranked shortlist for that profile.
- Profiles with the same role text always get the same scores, and are marked as such.

Two more views draw the same scores. Blue skills are a medium or strong fit (25 or more) for one profile, and orange skills for two or more.

- **Constellation**: skills gather around the profiles they fit, and shared skills sit in between. A bigger dot or a thicker link is a stronger fit; positions are approximate. Hover a profile to see its skills, or click it to keep that focus. Skills that are not a medium or strong fit for any profile are not drawn; open the list below the diagram to see them.
- **Fit lanes**: one lane per profile, with each skill placed by its score. Hover a skill to compare its scores across profiles. Scores under 10 are counted, not drawn.

Searching hides skills in these views without moving the others.

Fit is a word match, not a judgement of quality, and it does not show which skills a profile has installed. A row of low scores only means that no role description comes close to that skill, not that the skill is unneeded.

### Installed, disabled and used markers

Every view can mark what your own Hermes profiles do with a skill. Choose one profile, all of them together, or no markers. The details panel lists every profile.

| Marker | Meaning |
|---|---|
| Green disc | Used: Hermes has loaded the skill at least once |
| Pink ring | Installed, never used: the profile had a fair chance to use it |
| Pale square | Installed, too early to judge |
| Grey crossed ring | Disabled in the profile's `config.yaml` |
| None | Not installed |

A missing use only means something if the profile is really in use. So a skill stays "too early to judge" until at least 10 other skills (in a small profile, half of its other skills) have been used in that profile since it was added, or since an update replaced its file. History copied by cloning a profile is not counted, also after either profile has used the skill again. The totals and last use of each profile are shown above the diagram. As you use a profile, take a new snapshot and its markers catch up.

With all profiles together, a skill gets the first marker in the table that applies in any profile. The profile fit and fit lanes views always mark each profile separately.

### Refreshing the profile data

`npm run profiles:snapshot` reads your Hermes profiles and writes two files. It reads the corpus to match skill names, and never changes it.

- `data/profile-roles.json`: the `description` field from `~/.hermes/profile.yaml` and `~/.hermes/profiles/*/profile.yaml`.
- `data/profile-skills.json`: the installed, disabled and used skills of those profiles. Git ignores it, because it shows how you use Hermes. Skills that are not in the corpus are left out.

Take a snapshot soon after cloning a profile. It records how many uses came with the copy, which cannot be told exactly once both profiles have used the same skill. Without that record, the clone only gets the uses that are certain to be its own. The record is kept when you restore your whole Hermes folder from a backup, but not for a profile that you delete and create again. If the file system does not record when folders were created, nothing shows which profile is the original, so uses that both have in common count for neither.

Run it after editing a role, installing or using skills, or pulling a new corpus, then reload the page:

```bash
npm run profiles:snapshot
```

Use `-- --hermes-home <path>` to read another Hermes folder. Without the files, the profile views or the markers are unavailable, and the rest still works.

Preview production build locally:

```bash
npm run corpus:generate
npm run build
npm run serve
```

Then open `http://localhost:4173`.

## Run with Docker

Build and run with Compose:

```bash
docker compose up --build
```

This mounts your local Hermes skills directory read-only into the container at `/skills-ro`, regenerates the corpus there, builds the frontend, and serves the app on `http://localhost:4173`.

### Passing AWS settings to the container (optional)

`compose.yaml` forwards these variables from your shell or a `.env` file (copy `.env.example`) using `${VAR:-}`, so none are required and unset ones are simply empty:

`AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `CORPUS_SOURCE`, `CORPUS_S3_BUCKET`

```bash
CORPUS_SOURCE=s3 AWS_REGION=us-east-1 docker compose up --build
```

Note that `docker:start` still regenerates the local corpus on boot; with `CORPUS_SOURCE=s3` the browser gets the S3 copy instead of the regenerated local one (see below). The container does not mount `~/.aws`, so use env credentials (or an instance/task role) inside Docker. Never commit a `.env` file (it is gitignored). Credentials are supplied at runtime only: `.env` and common credential files (`.aws`, `*.pem`, `*.key`, `credentials`) are excluded at any depth from the Docker build context via `.dockerignore`, so they are never copied into the image.

## Available scripts

- `npm run dev` — Vite dev server
- `npm run build` — TypeScript check + production build
- `npm run preview` — Vite preview server
- `npm run corpus:generate` — generate `data/skills-corpus.json`
- `npm run profiles:snapshot` — save profile role descriptions to `data/profile-roles.json`
- `npm run corpus:publish` — validate and upload the corpus to S3 (`latest/` + `archive/<timestamp>/`)
- `npm run corpus:pull` — download the corpus from S3 into `data/skills-corpus.json`
- `npm run serve` — serve the built app with Express
- `npm test` — run the unit tests (`node --test`, no network or `~/.hermes/skills` needed)
- `npm run docker:start` — container startup command

## S3 corpus storage

The latest corpus can be stored in S3 so other machines/containers can pull or serve it. It is **opt-in**: with nothing configured the app behaves exactly as before (static `data/` directory).

### Bucket and key layout

Default bucket: `hermes-agent-skill-corpus`

```text
s3://hermes-agent-skill-corpus/
├── latest/skills-corpus.json                      # always the newest published corpus
└── archive/20261221T153000Z/skills-corpus.json    # immutable history copy (UTC timestamp)
```

Every upload uses `ContentType: application/json`, `ServerSideEncryption: AES256`, and object metadata `sha256` (of the body), `skill-count`, and `generated-at`. `corpus:pull` and the server check `sha256` against the downloaded bytes when present. Publishing writes the archive copy first, then `latest/`.

### Configuration

Credentials always come from the AWS SDK default provider chain (env vars, `AWS_PROFILE`/SSO, shared config, instance/task role). They are never hardcoded or logged.

- `CORPUS_S3_BUCKET` — bucket name (default `hermes-agent-skill-corpus`; `--bucket` flag wins)
- `AWS_REGION` — region (default `us-east-1`)
- `CORPUS_S3_ENDPOINT` — optional custom endpoint for LocalStack/MinIO (enables path-style addressing)
- `CORPUS_SOURCE=s3` — make the server serve `/data/skills-corpus.json` from S3 `latest/skills-corpus.json`
- `CORPUS_CACHE_TTL_SECONDS` — in-memory cache for the S3 response (default `60`, `0` disables)
- `CORPUS_S3_TIMEOUT_MS` — deadline in milliseconds for the whole S3 fetch including reading the body (default `10000`); on expiry the request is aborted, the shared in-flight request is cleared so the next request retries, and the route returns `502` (or the local fallback)
- `CORPUS_S3_FALLBACK_LOCAL=true` — serve the local `data/skills-corpus.json` if S3 fails (otherwise the server returns a `502` JSON error)

Empty values are treated as unset.

### Minimal IAM policy

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "PublishCorpus",
      "Effect": "Allow",
      "Action": "s3:PutObject",
      "Resource": [
        "arn:aws:s3:::hermes-agent-skill-corpus/latest/*",
        "arn:aws:s3:::hermes-agent-skill-corpus/archive/*"
      ]
    },
    {
      "Sid": "ReadLatestCorpus",
      "Effect": "Allow",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::hermes-agent-skill-corpus/latest/*"
    },
    {
      "Sid": "ListBucket",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::hermes-agent-skill-corpus"
    }
  ]
}
```

- If bucket versioning is on, also allow `s3:GetObjectVersion` on `latest/*`.
- To let `corpus:publish` create and set up the bucket, also allow `s3:CreateBucket`, `s3:GetBucketPublicAccessBlock`, `s3:PutBucketPublicAccessBlock`, `s3:GetBucketVersioning` and `s3:PutBucketVersioning` on `arn:aws:s3:::hermes-agent-skill-corpus`. Without the last four, publishing still works but prints a warning for each check or change it had to skip.
- To `corpus:pull --key archive/...` add `s3:GetObject` on `archive/*`.
- Read-only consumers (the server, `corpus:pull`) only need the `ReadLatestCorpus` statement.

### Bucket setup

`corpus:publish` sets up the bucket before uploading. This is idempotent: every run compares the bucket with the wanted state and changes only what is missing, so an interrupted setup is finished by the next publish. Each change is printed.

- **Missing bucket:** created in `AWS_REGION` (default `us-east-1`). If it cannot be created (no permission, name taken by another account), the command exits `1` and uploads nothing. Check `--bucket` for typos, since a mistyped name creates a new bucket.
- **Public access:** blocked on buckets it creates. A bucket that already existed is never changed, but you get a warning if it does not block all public access (the corpus contains skill bodies).
- **Versioning:** enabled if it was never configured, including on a bucket that already existed. If it was suspended, it is left that way with a warning.
- **Checks it is not allowed to make:** printed as `Warning: ...` on stderr, and the upload continues.

`corpus:pull` and the server never create a bucket; they fail with an error if it is missing.

Not automated:

- **Default encryption**: new AWS buckets use SSE-S3 (AES256) already, and uploads also request it explicitly.
- Add a **lifecycle rule** on the `archive/` prefix (e.g. expire or move to Glacier after N days) so history does not grow forever.

### Run manually

> **Publish and pull verified against real AWS on 2026-12-23** (`us-east-1`, 366 skills): the corpus was uploaded to `archive/` and `latest/`, then pulled back with a matching SHA-256. Serving the app from S3 (step 5) has not been verified against real AWS yet; it is covered by unit tests with a mocked S3 client. Timestamps, counts and checksums in the sample outputs will differ on your machine.

1. Generate the corpus from `~/.hermes/skills`:

   ```bash
   npm run corpus:generate
   ```

   Prints `Generated corpus with <N> skills at <repo>/data/skills-corpus.json` (not re-run while writing this section, to avoid overwriting the checked-in corpus).

2. Validate and preview the upload without any S3 calls (zero AWS calls, no credentials needed):

   ```bash
   npm run corpus:publish -- --dry-run
   ```

   Expected output (real run against the checked-in corpus; the archive timestamp is the current UTC time):

   ```text
   [dry-run] Validation passed. No S3 calls were made.
   Input:   /path/to/d3-hermes-skill-corpus/data/skills-corpus.json
   Bucket:  hermes-agent-skill-corpus (region us-east-1)
   Skills:  192 (generatedAt 2026-06-15T16:13:07.865Z)
   Bytes:   351845
   SHA-256: d4458a92b5630bcab6266019f2a1302f5575e4ed1214beb5165abf770b7de7e2
   Would upload:
     s3://hermes-agent-skill-corpus/archive/20261221T172651Z/skills-corpus.json
     s3://hermes-agent-skill-corpus/latest/skills-corpus.json
   The bucket was not checked. A real publish creates it (private, versioned) if it does not exist.
   ```

3. Publish for real, creating the bucket if needed (flags: `--bucket NAME`, `--input FILE`, `--no-archive`):

   ```bash
   npm run corpus:publish
   ```

   Expected output (from a real run, local path and checksum shortened):

   ```text
   Validated /path/to/data/skills-corpus.json: 366 skills, 4651432 bytes, sha256 474b484b…
   Uploaded s3://hermes-agent-skill-corpus/archive/20261223T212423Z/skills-corpus.json
   Uploaded s3://hermes-agent-skill-corpus/latest/skills-corpus.json
   Latest corpus: s3://hermes-agent-skill-corpus/latest/skills-corpus.json
   ```

   Failures exit non-zero with an actionable message on stderr (missing file, invalid JSON, a bucket that cannot be created, `AccessDenied`, missing credentials), e.g. `Error: Bucket name "x" is already taken by another AWS account. ...`.

4. Pull the latest corpus back down (flags: `--bucket`, `--key`, `--output`):

   ```bash
   npm run corpus:pull
   ```

   Expected output (from a real run, local path and checksum shortened):

   ```text
   Downloaded s3://hermes-agent-skill-corpus/latest/skills-corpus.json
   Checksum OK (sha256 474b484b…)
   Wrote /path/to/data/skills-corpus.json: 366 skills, 4651432 bytes
   ```

   The file is written atomically (temp file + rename); a checksum mismatch or invalid JSON leaves the existing file untouched.

5. Serve the app with the corpus coming from S3:

   ```bash
   npm run build
   CORPUS_SOURCE=s3 npm run serve
   ```

   Expected output (format only — not yet run against real AWS):

   ```text
   Serving /data/skills-corpus.json from S3 (CORPUS_SOURCE=s3)
   Hermes Skill Corpus Explorer listening on http://0.0.0.0:4173
   ```

   Responses carry an `X-Corpus-Source` header (`s3`, `s3-cache`, or `local-fallback`). If S3 fails and `CORPUS_S3_FALLBACK_LOCAL` is not `true`, the endpoint returns `502` with `{"error":"Failed to load corpus from S3","detail":"..."}`. (Verified locally without credentials: the 502 and the local-fallback paths both behave as described.)

## Testing

```bash
npm test
```

Uses Node's built-in test runner plus `aws-sdk-client-mock`, so no network, AWS account, or `~/.hermes/skills` is needed. Only `test/**/*.test.mjs` is run (never `node_modules` or `dist`). Real output from the last run:

```text
# tests 101
# suites 18
# pass 101
# fail 0
```

Coverage: key layout and timestamp format, `PutObject` parameters (bucket, content type, SSE, metadata, body sha256), validation failures, `--dry-run` making zero S3 calls, `--no-archive`, error mapping (`NoSuchBucket`, `AccessDenied`, missing credentials), idempotent bucket setup (creation, repeat runs, recovery after a partial failure, warnings), pull checksum match/mismatch, atomic writes, and the server route (cache hit/miss/TTL expiry, 502 on S3 errors, local fallback). CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm test`, and `npm run build` on pull requests and pushes to `main`.

## Notes for Phase 1.1

- The explorer still focuses on category/folder hierarchy plus skill metadata, with lightweight enhancements layered onto the existing Phase 1 structure.
- Search is intentionally simple and local: substring matching against skill names, slugs, and tags.
- Related-skill highlighting is tree-based rather than a separate overlay/graph.
- Docker could not be validated on this machine if the `docker` CLI is unavailable.

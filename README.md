# DocChat: chat with your documents, with sources

Sign up, upload PDFs, Word files, text or Markdown, and ask questions in plain language. Every answer cites the exact passages it came from. If your documents don't contain the answer, DocChat says so instead of guessing.

TypeScript throughout: **Next.js 16 + Tailwind 4** web app, **Express 5** API, **MongoDB Atlas** (Vector Search + Atlas Search), **Claude** for answers and page reading, **Voyage AI** embeddings.

---

## Run it

### One command (Docker)

```bash
cp .env.example .env      # then fill in ANTHROPIC_API_KEY and EMBEDDING_API_KEY (Voyage AI)
docker compose up --build # → http://localhost:3000
```

This starts three containers: `mongo` (MongoDB Atlas Local, which includes Search and Vector Search), `api` (:4000) and `web` (:3000). Uploaded files go in a Docker volume.

### Development

```bash
npm install
docker compose up -d mongo
npm run dev               # API on :4000, web on :3000 (reads .env)
npm test                  # API integration tests (fake LLM + embeddings, real Atlas Local)
npm run eval              # answer-quality eval against the real models (uses your keys)
```

### Deploy (Vercel + MongoDB Atlas)

Create two Vercel projects from this repo:

| Project | Root directory | Environment |
|---|---|---|
| API | `apps/api` | `MONGODB_URI` (Atlas), `ANTHROPIC_API_KEY`, `EMBEDDING_API_KEY` (Voyage), `INTERNAL_SECRET`, plus a **private** Vercel Blob store connected to the project (this sets `BLOB_STORE_ID`; the API signs in to Blob with Vercel OIDC, and older stores that set `BLOB_READ_WRITE_TOKEN` also work) |
| Web | `apps/web` | `API_INTERNAL_URL=https://<api-project>.vercel.app` |

Vercel detects Express from `apps/api/index.js`, which re-exports the app that `npm run build` compiled into `dist/`. Vercel's own TypeScript step is skipped because it resolves some packages to their CommonJS types and fails the build. The web app proxies `/api/*` to the API, so the browser only ever talks to one origin and the session cookie stays first-party. Atlas needs network access from Vercel; on the free tier that means `0.0.0.0/0` (see Risks).

Three things to get right on Vercel:
- `API_INTERNAL_URL` is read when the web app is **built** (Next.js rewrites are compiled in), so set it before the first deploy and redeploy after changing it.
- Long ingestion jobs hand off to a new invocation by calling the API's own `/api/internal/jobs/:id/drive`, authenticated with `INTERNAL_SECRET`. If Deployment Protection is on for the API project, set `SELF_URL` to a URL that call can reach (the production domain), or the job only continues when the user's browser polls.
- No `vercel.json` is needed for the API: the default 300 s function limit (Hobby and Pro, with Fluid compute) covers the 240 s work budget per invocation.

---

## How it works

```
upload ─► private file store ─► job: parse ─► vision (tables/scans) ─► chunk ─► embed ─► summarize ─► ACTIVATE
                                   │                                                         (one transaction: new version
                                   └ text layer + layout heuristics                           becomes current, old one is
                                                                                              deleted)
question ─► rewrite to standalone query (history used only here)
         ─► hybrid search over the user's CURRENT versions: vector (Voyage) + BM25 (Atlas Search), fused with RRF
         ─► authoritative re-read of each hit (user + active version), relevance gate
         ─► Claude with search_result blocks + citations ─► "no citation, no claim" check ─► stream to UI
```

**Ingestion** (`apps/api/src/ingest`) runs as a resumable job. Each step does a small batch (40 pages parsed, 6 pages through vision, 128 chunks embedded) and saves a cursor. That way it survives serverless time limits and restarts. Locally the job runs in-process. On Vercel it runs inside `waitUntil` and hands itself to a new invocation before the 300 s limit, and polling the status endpoint restarts any job that has stalled.

- **PDFs:** the text layer is rebuilt into lines and cells from item positions. Pages that look tabular (runs of multi-cell rows) or have no visible text (scans) go to **Claude vision** one page at a time, and come back as Markdown with real tables. A per-document cap (`VISION_PAGE_CAP`, default 60) limits cost. Pages over the cap fall back to a Markdown table rebuilt from the text layer, and the document card shows a warning.
- **Chunking** follows the document's structure. Headings are tracked and stored with every chunk ("Contract › 4. Fees") and added to the text before embedding. Tables are never mixed with prose. Large tables are split by rows with the header row repeated in each part.
- **Discovery:** after ingestion each document gets a summary, key topics and suggested questions, for files written by someone else.
- **Prompt-injection check:** chunks that look like instructions aimed at an AI get a visible warning on the document. They're treated as data in the prompt and never followed.

**Answering** (`apps/api/src/rag`) passes the retrieved chunks to Claude as `search_result` content blocks with citations turned on. Each chunk is split into small citable units (sentence groups, or single table rows), so every citation points at a precise passage. The UI shows numbered chips. Clicking one opens the quoted passage highlighted in its section, with document, version and page, and a link to open the original PDF at that page.

---

## Decisions and trade-offs

Each one traces back to something users told us.

**1. "A wrong answer is worse than no answer, and I need to see where each answer came from."** → **No citation, no claim.** This is the decision I'd defend hardest.
- Answers can only come from retrieved passages. Claude's citation feature returns cited text taken verbatim from those passages; the model doesn't paraphrase it.
- If the model's final answer has *zero* citations, it's withheld and shown as "Not found in your documents". If something was drafted, the user is told so.
- A relevance gate drops chunks that only vector search found below `MIN_VECTOR_SCORE`. Chunks that also matched on keywords always pass. If nothing passes, the app refuses without calling the model at all.
- *Trade-off:* the app will sometimes refuse when an answer existed (a miss). The eval counts misses separately from wrong answers. For this audience a miss costs a re-phrase; a wrong answer costs a bad decision.

**2. "My documents are private."** → A single privacy boundary.
- Every content query goes through `forUser(userId)` in `db/repo.ts`. Vector and text searches *pre-filter* on `userId`, and every hit is re-read with `userId` in the filter.
- Files live under `u/<userId>/…` and are served only through authenticated routes (private Blob storage on Vercel).
- Sessions use httpOnly cookies, and CSRF is blocked with a required custom header. Document text is never logged.
- `test/isolation.test.ts` tries every cross-user path: list, read, chunk, file, chat, scoping a chat, versioning, deleting, registering someone else's stored file.
- *Trade-off:* MongoDB has no row-level security like Postgres. Isolation is enforced in code plus tests rather than by the database, so it's one disciplined layer instead of two independent ones.

**3. "I can't have answers coming from the old version."** → Explicit versions with an atomic switch.
- Uploading a file whose name matches an existing document asks "Replace with new version" or "Keep both".
- The new version is processed in the background *while the old one keeps answering*, so there's no gap. When it's ready, one transaction makes it current and deletes the old version's chunks, pages and file.
- Retrieval only ever reads current versions, and because Atlas search indexes are eventually consistent, every hit is re-checked against the collection.
- Chat history is used only to rewrite the question, never as context for the answer. An earlier answer quoting v1 can't leak into an answer after v2.
- Old answers that cited a replaced version are flagged "replaced — ask again".

**4. "Long PDFs full of tables."** → Vision only where it pays off. Sending every page to a vision model is the most accurate option but slow and expensive for a 300-page report. The text layer handles prose well, so only table pages and scans go to vision, up to a cap. Tables are chunked as tables and cited row by row.

**5. "Half my documents were written by other people."** → Summaries, topics and suggested questions per document, and a warning for embedded "instructions to the AI". The answer prompt treats all document text as untrusted data.

**6. "When I delete something, I expect it to be gone."** → Hard delete in one transaction: document, all versions, pages, chunks with their embeddings, and jobs, then the files. **Answers that cited the document are redacted too**, because an answer is content derived from the document. Deleting the account removes everything. `test/deletion.test.ts` checks every collection and the file on disk.

**Projects.** A user creates projects (a deal, a client, a policy set). Each project has its own files and its own chats, and a chat answers only from its project's files: retrieval takes the current version of each document *in that project* as its pre-filter, so the search indexes need no new fields. Chats aren't shared between projects. Deleting a project is a hard delete of everything in it (files, versions, chunks, chats, answers) in one transaction. Data from before projects existed is moved into a "My documents" project the first time the user loads the app. Chats get a short topic title from the light model, written from the question only. A file can be moved to another project (from its details panel, with Undo): from then on only that project's chats retrieve from it, while earlier answers in the old project keep their quotes, because they were answered while the file was there.

**Other choices**
- **Hybrid search (vector + BM25, RRF).** People ask about clause numbers, product codes, names and figures from tables, which embeddings blur. BM25 catches exact terms; vectors catch paraphrases.
- **MongoDB Atlas for everything**, including vectors. One store means one transaction for deletes and version switches, and nothing to keep in sync. Atlas Local gives the same Search APIs in Docker.
- **Models:** `claude-opus-5-5` for answers and page vision (accuracy matters most there), `claude-haiku-5-5` for query rewriting and summaries. Both are configurable. Server-side refusal fallbacks are on for the Opus calls.
- **Voyage AI embeddings** (`voyage-4`). Anthropic has no embedding model and recommends Voyage; it embeds questions and passages differently (`input_type`), which helps retrieval. The plan was xAI, but the xAI account offered only chat, image and voice models. Any OpenAI-compatible endpoint can be used instead (`EMBEDDING_PROVIDER=openai-compatible`). The vector index dimension is detected from the model at startup, and the app refuses to start if it changes, instead of silently mixing incompatible vectors.
- **Auth built in** (bcrypt, hashed session tokens in Mongo, rate limits on login, signup, upload and asking). No third party sees user identities.

## What I chose not to build (and why)

| Not built | Why |
|---|---|
| Sharing, teams, roles | Privacy is the first promise. Sharing changes the threat model and needs its own design, beyond a first version. |
| Password reset / email verification | Needs email infrastructure and a sender domain. It's the first thing to add before a public launch. |
| XLSX, PPTX, HTML, images | PDF and DOCX cover contracts, policies, manuals and reports. Spreadsheets need their own table-first pipeline rather than a bolt-on. |
| OCR past the vision cap | Cost control. Over the cap the user sees which pages were read from the text layer only. |
| Answer feedback, analytics | Useful, but the eval script is the quality loop for now. |
| Reranker model | RRF plus a strong answer model is good enough for a first version. A reranker is the next step if the eval shows retrieval misses. |
| Conversation memory in answers | Deliberate. See decision 3. |

## Biggest risks

1. **Silent retrieval misses.** If the right passage isn't retrieved, the app says "not found" even though the answer exists. That's safe but frustrating. Mitigations so far: hybrid search, heading context, table-aware chunks and the eval. `MIN_VECTOR_SCORE` must be calibrated for the embedding model in use (run `npm run eval`).
2. **Table extraction errors.** Vision can misread a dense table, and a misread number gets cited with full confidence. Citations make this checkable (the panel shows the passage, and "Open original" goes to the page), but users may not check.
3. **Third-party processing.** Document text goes to Anthropic (answers, vision) and Voyage AI (embeddings). Their retention and training terms are part of the privacy promise and should be checked, and zero-data-retention agreements arranged, before real customers use it.
4. **Isolation enforced in code, not the database.** One missed `userId` filter in a new query would leak data. Mitigations: a single repository module, a rule in `CLAUDE.md`, and the isolation tests.
5. **Atlas network exposure.** Vercel has no static IPs on lower plans, so Atlas must allow `0.0.0.0/0` and rely on credentials alone. Fix with Vercel Secure Compute or static IPs, or by hosting the API somewhere with a fixed egress IP.
6. **Prompt injection.** Third-party documents can try to steer the model. The model is told to treat them as data, risky text is flagged, and answers can only cite. Still, no defense here is perfect.
7. **Deletion edge cases.** If Blob deletion fails after the database transaction commits, the file is orphaned (the failure is logged). A periodic sweep of storage against the database is the next step.

## Testing

- `npm test` runs 20 tests against a real Atlas Local with deterministic fake models: isolation, version replacement (including the old file being gone from disk), hard delete with redaction, account deletion, PDF table reconstruction, chunking and DOCX conversion.
- `npm run eval` uploads fixture documents and asks 17 questions: 11 answerable (including table lookups) and 6 that must be refused (including an off-topic question and a prompt-injection attempt). It reports **wrong answers** separately from **misses**. It needs real keys.

## Project layout

```
apps/api/src
  db/repo.ts        user-scoped data access (the privacy boundary)
  ingest/           pdf.ts (layout + table detection), chunk.ts, pipeline.ts (stages), runner.ts (resumable jobs)
  rag/              retrieve.ts (hybrid + RRF + authoritative re-read), answer.ts (citations, no-citation-no-claim)
  ai/               claude.ts, embeddings.ts, prompts.ts (with fakes for tests)
  auth/ routes/ storage/
apps/web/src
  components/       Workspace, ChatView, Answer, CitationPanel, DocumentDrawer, …
docs/AI_SETUP.md    how AI was used, the main prompts, and where it was wrong
```

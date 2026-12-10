# Build Plan — Chat With Your Documents (ViralLens take-home)

## Decisions locked in discussion
| Area | Choice |
|---|---|
| Stack | TypeScript monorepo: `apps/web` (Next.js App Router + Tailwind), `apps/api` (Express), `packages/shared` (zod schemas/types) |
| Answers, summaries, table/scanned-page vision | Claude (Anthropic API) |
| Embeddings | Voyage AI `voyage-4` (questions and passages embedded as `query` / `document`); any OpenAI-compatible endpoint also supported. Changed from xAI during the build: the xAI account offered no embedding model |
| Database | MongoDB Atlas (Vector Search + Atlas Search). Local: `mongodb/mongodb-atlas-local` in Docker |
| Hosting | Vercel for web and API (two projects from one repo) + Atlas cluster |
| Local run | `docker compose up` (atlas-local + api + web) |
| PDF tables | Text layer for every page; pages that look like tables, or have no text layer (scans), go to Claude vision → Markdown |
| Git | Local commit per milestone |

## How each user quote maps to the design
1. **"Wrong answer worse than none; show sources."** Claude's native *citations* (search-result content blocks), so every cited span is verbatim from a retrieved chunk, never paraphrased by the model. Policy: *no citation, no claim*. An answer with no citations is shown as "not found in your documents". There is a relevance gate before generation: if retrieval finds nothing strong enough, the app refuses without calling the LLM. Clicking a citation opens a panel with the exact passage, document, version and page, plus a link to the original page.
2. **"My documents are private."** Every collection carries `userId`. All DB access goes through one repository layer where `userId` is a required parameter (no raw collection access elsewhere). Vector and text searches pre-filter on `userId`. Results are re-fetched authoritatively with `userId` + active version. Files are stored under per-user keys and served only through authenticated API routes. Document text is never logged. Integration tests check that user B cannot list, search, cite or fetch user A's data.
3. **"Newer version → never answer from the old one."** Each `document` has `versions`. Uploading a file whose name matches an existing doc offers "new version of X?". The new version builds in the background while the old one keeps answering, so there's no gap. When it is ready, one transaction flips `currentVersionId` and deletes the old version's chunks and file. A small "superseded" stub remains so old chat citations read "from v1 (superseded)".
4. **"Long PDFs full of tables."** `unpdf`/pdf.js extracts text and positions per page. A heuristic flags tabular pages (column alignment, numeric density) and empty pages (scans), and Claude vision turns those single pages into Markdown with real tables. Chunking is structure-aware: headings carry into each chunk, tables are their own chunks, and large tables are split by rows with the header row repeated. Each chunk is embedded with a context header (doc title › section › page). Vision has a per-document page cap for cost; pages over the cap get a visible warning.
5. **"Written by other people; I don't know what's in them."** Discovery: after ingest, each document gets a summary, key topics and 5 suggested questions, and chats are grouped in projects that each search only their own files (added after the first build, at the user's request). Security: document text goes in only as data blocks, the system prompt tells the model to treat it as untrusted content, and chunks that look like instructions to an AI ("ignore previous…") are flagged on the document card.
6. **"When I delete something, it's gone."** Hard delete in one transaction: file, all versions, chunks/embeddings, summary. Past chat answers that cited the document are **redacted** ("answer removed — its source was deleted"), because an answer is derived content. Account deletion purges everything. No soft delete.

## Data model (MongoDB)
- `users` { email (unique), passwordHash (bcrypt), createdAt }
- `sessions` { tokenHash, userId, expiresAt } with a TTL index; httpOnly, Secure, SameSite=Lax cookie
- `documents` { userId, title, currentVersionId, createdAt, updatedAt }
- `versions` { userId, documentId, n, filename, mime, size, sha256, fileKey, status: queued|parsing|embedding|ready|failed|superseded, progress, pageCount, summary, topics, suggestedQuestions, warnings[] }
- `chunks` { userId, documentId, versionId, kind: text|table, pageStart, pageEnd, heading, text, embedding[] }, with a vector index (filter: userId, versionId) and a search index (BM25, filter: userId, versionId)
- `jobs` { userId, versionId, step, cursor, attempts, lockedUntil } for resumable ingestion
- `projects` { userId, name }; documents and chats carry `projectId`
- `chats` { userId, projectId, title }, `messages` { userId, chatId, role, content, citations[], outcome: answered|not_found|redacted }

## Retrieval and answering
1. Rewrite the question into a standalone query using recent chat turns (Claude Haiku).
2. Hybrid search: `$vectorSearch` top-30 + `$search` top-30, both filtered by `userId` and active `versionId`s, merged with Reciprocal Rank Fusion in TypeScript.
3. Authoritative re-fetch of the top-12 chunks from `chunks` (userId + active versions). Stale index hits are dropped here.
4. Relevance gate, then Claude Sonnet with search-result blocks and citations on, streamed over SSE.
5. Store the message with resolved citations (chunkId, doc, version, page, cited text).

## Ingestion on Vercel
- The browser uploads straight to file storage with a signed/handled token, which avoids the 4.5 MB function body limit. Storage sits behind a `FileStore` interface: local disk in Docker, a private Vercel Blob store in production (private-access support to be confirmed at build time, fallback: GridFS).
- Jobs run in steps (about 5 pages per step). Each step re-invokes itself with `waitUntil` + an internal secret, and the status-poll endpoint also restarts stalled jobs. Locally the same runner loops in-process.
- Next.js rewrites `/api/*` to the API deployment so cookies stay first-party.

## Milestones (one commit each)
0. Scaffold monorepo, compose with atlas-local, env handling, CLAUDE.md
1. Auth: signup, login, logout, session middleware, rate limiting, delete account
2. Upload + FileStore + job runner + parsers (PDF text layer, DOCX via mammoth, TXT/MD)
3. Table/scan detection + Claude vision, chunker, embeddings, index creation
4. Hybrid retrieval + chat with Claude citations, streaming, relevance gate
5. Versioning flow + hard delete + citation redaction
6. Summaries, suggested questions, injection flags, per-doc chat scope
7. UI polish: library, upload progress, chat, citation panel, empty and error states
8. Tests (isolation, delete, version swap) + eval set (answerable and should-refuse questions)
9. Vercel configs + deploy, README, AI-setup notes

## Deliberately not building (README will explain)
Sharing/teams, SSO, password reset/email verification (needs email infrastructure), XLSX/PPTX, OCR past the vision page cap, billing, multi-language tuning.

## Needed from you before or during the build
- `ANTHROPIC_API_KEY` and a Voyage AI API key
- An Atlas cluster connection string (for deploy; local uses Docker)
- A Vercel account; you run `vercel login` and link the projects yourself

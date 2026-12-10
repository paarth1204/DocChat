# DocChat — working rules for AI assistants

Chat-with-your-documents app. TypeScript monorepo: `apps/api` (Express 5, MongoDB Atlas, Claude, Voyage AI embeddings) and `apps/web` (Next.js 16 + Tailwind 4). Read `PLAN.md` for the design and `README.md` for decisions.

## Non-negotiables (these come from user research; do not trade them away)
1. **Privacy boundary.** All content access goes through `apps/api/src/db/repo.ts` → `forUser(userId)`. Never query `documents/versions/pages/chunks/chats/messages` directly anywhere else. Every filter, search pre-filter and re-fetch includes `userId`. If you add a query, add a cross-user case to `test/isolation.test.ts`.
2. **No citation, no claim.** Answers come only from retrieved chunks passed as `search_result` blocks with citations on. An answer with zero citations is stored as `not_found`, never shown as an answer. Don't add "general knowledge" fallbacks.
3. **Only the current version answers, and only from the chat's project.** Retrieval reads `activeVersionIds(projectId)`. Search index hits are candidates only; `fetchChunks()` re-reads authoritatively (Atlas Search is eventually consistent).
4. **Delete means gone.** Hard delete in a transaction + file removal + redaction of answers that cited the document. No soft delete flags.
5. **Document text is untrusted data.** Never log it, never put it in error messages, never let it act as instructions (see `ai/prompts.ts`).

## Commands
- `docker compose up -d mongo` — Atlas Local (MongoDB + Search + Vector Search) for dev/tests
- `npm run dev` — API on :4000, web on :3000 (needs `.env`, see `.env.example`)
- `npm test` — API integration tests with fake LLM/embeddings (needs the mongo container)
- `npm run typecheck`
- `docker compose up --build` — everything

## Conventions
- ESM, `.js` suffix in relative imports in `apps/api`.
- Claude calls only through `ai/claude.ts`; embeddings only through `ai/embeddings.ts`. Both have `fake` implementations for tests — keep them deterministic.
- Models: `ANSWER_MODEL` (default `claude-opus-5-5`) for answers and page vision; `LIGHT_MODEL` (`claude-haiku-5-5`) for query rewriting and summaries. Opus 5.5 can't disable thinking; control cost with `output_config.effort`.
- Ingestion work must stay in small resumable steps (`ingest/pipeline.ts`): serverless functions time out.
- `apps/web` is Next.js 16 — APIs differ from older versions. Check `node_modules/next/dist/docs/` before using a Next API you haven't used here.
- User-facing errors: plain language, say what to do next.

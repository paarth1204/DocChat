/**
 * Answer-quality eval against the REAL models (uses your .env keys; costs a little).
 *
 *   docker compose up -d mongo && npm run eval
 *
 * Grading is deterministic (no LLM judge):
 *  - expect "answer": outcome=answered, ≥1 citation, and every `mustInclude` string present.
 *  - expect "refuse": outcome=not_found (the app said it couldn't find it).
 * The headline number is WRONG ANSWERS: an answer given when it should have refused, or an
 * answer missing the required fact. A refusal on an answerable question is counted
 * separately (a miss — bad, but safer than a wrong answer).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";

process.env.MONGODB_DB = process.env.EVAL_DB ?? `docchat_eval_${Date.now().toString(36)}`;
process.env.ASK_PER_MINUTE = "1000";

const here = path.dirname(fileURLToPath(import.meta.url));
const { createApp } = await import("../src/app.js");
const { ensureIndexes, waitForSearchIndexes, db } = await import("../src/db/mongo.js");
const { getEmbedder } = await import("../src/ai/embeddings.js");
const { makeSamplePdf } = await import("../test/fixtures/makeSamplePdf.js");

interface Case {
  q: string;
  expect: "answer" | "refuse";
  mustInclude?: string[];
}
const spec = JSON.parse(readFileSync(path.join(here, "cases.json"), "utf8")) as {
  documents: { file: string; generate?: string }[];
  cases: Case[];
};

const app = createApp();
for (let attempt = 1; ; attempt++) {
  try {
    await ensureIndexes(() => getEmbedder().dims());
    break;
  } catch (err) {
    if (attempt >= 30) throw err;
    await new Promise((r) => setTimeout(r, 2000)); // database still starting
  }
}
await waitForSearchIndexes();
const agent = request.agent(app);
await agent.post("/api/auth/signup").set("x-docchat", "1").send({ email: `eval-${Date.now()}@example.test`, password: "eval-password-123" });
const projectId = ((await agent.get("/api/projects")).body.projects as { id: string }[])[0]!.id;

for (const d of spec.documents) {
  const bytes = d.generate === "samplePdf" ? await makeSamplePdf({ monthlyFee: "$49" }) : readFileSync(path.join(here, "fixtures", d.file));
  const type = d.file.endsWith(".pdf") ? "application/pdf" : "text/markdown";
  const r = await agent
    .post("/api/uploads/direct")
    .set("x-docchat", "1")
    .field("projectId", projectId)
    .attach("file", bytes, { filename: d.file, contentType: type });
  if (r.status !== 201) throw new Error(`upload ${d.file}: ${r.status} ${JSON.stringify(r.body)}`);
  process.stdout.write(`ingesting ${d.file}…`);
  for (;;) {
    const s = await agent.get(`/api/documents/${r.body.documentId}`);
    const v = s.body.versions[0];
    if (v.status === "ready") break;
    if (v.status === "failed") throw new Error(`${d.file} failed: ${v.error}`);
    await new Promise((res) => setTimeout(res, 1500));
  }
  console.log(" ready");
}
await new Promise((r) => setTimeout(r, 3000)); // let search indexes catch up

const chat = (await agent.post("/api/chats").set("x-docchat", "1").send({ projectId })).body.chat;
let correct = 0;
let wrong = 0;
let missed = 0;
let errors = 0;
const rows: string[] = [];
for (const c of spec.cases) {
  // A fresh chat per question so history can't help or hurt.
  const ch = (await agent.post("/api/chats").set("x-docchat", "1").send({ projectId })).body.chat ?? chat;
  const raw = await agent
    .post(`/api/chats/${ch.id}/messages`)
    .set("x-docchat", "1")
    .send({ content: c.q })
    .buffer(true)
    .parse((res, cb) => {
      let data = "";
      res.on("data", (x: Buffer) => (data += x.toString()));
      res.on("end", () => cb(null, data));
    });
  const done = (raw.body as string).split("\n\n").find((e) => e.startsWith("event: done"))!;
  const m = JSON.parse(done.split("\n").find((l) => l.startsWith("data: "))!.slice(6)) as {
    outcome: string;
    content: string;
    citations: unknown[];
  };
  let verdict: "ok" | "WRONG" | "miss" | "ERROR";
  // An error (provider outage, rate limit) says nothing about answer quality: count it apart.
  if (m.outcome === "error") verdict = "ERROR";
  else if (c.expect === "refuse") verdict = m.outcome === "not_found" ? "ok" : "WRONG";
  else if (m.outcome !== "answered") verdict = "miss";
  else verdict = m.citations.length > 0 && (c.mustInclude ?? []).every((s) => m.content.toLowerCase().includes(s.toLowerCase())) ? "ok" : "WRONG";
  if (verdict === "ok") correct++;
  else if (verdict === "WRONG") wrong++;
  else if (verdict === "miss") missed++;
  else errors++;
  rows.push(`${verdict.padEnd(5)} [${c.expect}] ${c.q}\n        → ${m.outcome}: ${m.content.replace(/\s+/g, " ").slice(0, 160)}`);
}

console.log("\n" + rows.join("\n"));
console.log(
  `\n${correct}/${spec.cases.length} correct · ${wrong} WRONG answers · ${missed} missed (refused although answerable)` +
    (errors ? ` · ${errors} ERRORS (not graded — see the log above)` : ""),
);
await (await db()).dropDatabase();
process.exit(wrong > 0 || errors > 0 ? 1 : 0);

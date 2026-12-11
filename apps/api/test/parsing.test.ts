import { describe, expect, it } from "vitest";
import { chunkPages, citationBlocks } from "../src/ingest/chunk.js";
import { layoutPage, parsePdfPages } from "../src/ingest/pdf.js";
import { htmlToMarkdown } from "../src/ingest/textFormats.js";
import { makeSamplePdf } from "./fixtures/makeSamplePdf.js";
import { compactRanges } from "../src/ingest/pipeline.js";

describe("PDF layout parsing", () => {
  it("rebuilds a text-layer table as a Markdown table and flags the page for vision", async () => {
    const pdf = await makeSamplePdf({ monthlyFee: "$49" });
    const [p1, p2] = await parsePdfPages(pdf, [1, 2]);
    expect(p1!.visionReason).toBeNull();
    expect(p1!.text).toMatch(/^## Acme Service Agreement/);
    expect(p2!.visionReason).toBe("table");
    expect(p2!.text).toContain("| Plan | Monthly fee | Seats | Storage |");
    expect(p2!.text).toContain("| Starter | $49 | 5 | 10 GB |");
  });

  // Positioned text items: one per cell, 8 pt text, columns 90 pt apart.
  const row = (y: number, cells: string[]) =>
    cells.map((str, c) => ({ str, x: 50 + c * 90, y, width: str.length * 4, height: 8, fontSize: 8 }));

  it("detects tables whose rows are padded about 2x the font size apart", () => {
    // 16 pt row pitch is more than the 1.9x-font paragraph gap, but it is regular.
    const items = [
      { str: "Latest laboratory results", x: 50, y: 800, width: 120, height: 13, fontSize: 13 },
      ...row(770, ["Patient ID", "Test", "Result", "Flag"]),
      ...row(754, ["RGH-10231", "Troponin I", "1.8 ng/mL", "High"]),
      ...row(738, ["RGH-10244", "Potassium", "3.2 mmol/L", "Low"]),
      ...row(722, ["RGH-10257", "eGFR", "72 mL/min", "Normal"]),
    ];
    const { text, tableLike } = layoutPage(items);
    expect(tableLike).toBe(true);
    expect(text).toContain("| Patient ID | Test | Result | Flag |");
    expect(text).toContain("| RGH-10257 | eGFR | 72 mL/min | Normal |");
  });

  it("does not join unevenly spaced multi-cell lines into a table", () => {
    const items = [...row(700, ["a", "b", "c"]), ...row(684, ["d", "e", "f"]), ...row(640, ["g", "h", "i"])];
    expect(layoutPage(items).tableLike).toBe(false);
  });
});

describe("chunking", () => {
  it("keeps headings as context and never mixes tables with prose", () => {
    const chunks = chunkPages([
      { page: 1, text: "# Contract\n\n## Fees\n\nFees are listed below.\n\n| Plan | Fee |\n| --- | --- |\n| A | $1 |\n\nAfter the table." },
    ]);
    const table = chunks.find((c) => c.kind === "table")!;
    expect(table.heading).toBe("Contract › Fees");
    expect(table.text).toContain("Fees are listed below."); // short lead-in stays with its table
    expect(table.text).toContain("| A | $1 |");
    expect(chunks.find((c) => c.kind === "text" && c.text.includes("After the table"))).toBeTruthy();
  });

  it("splits large tables by rows and repeats the header in every part", () => {
    const rows = Array.from({ length: 200 }, (_, i) => `| Item ${i} | ${i * 10} | some longer description text |`);
    const md = ["| Name | Amount | Notes |", "| --- | --- | --- |", ...rows].join("\n");
    const chunks = chunkPages([{ page: 3, text: md }]);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.kind).toBe("table");
      expect(c.text.startsWith("| Name | Amount | Notes |\n| --- | --- | --- |")).toBe(true);
      expect(c.pageStart).toBe(3);
    }
    const all = chunks.map((c) => c.text).join("\n");
    for (const r of rows) expect(all).toContain(r);
  });

  it("records page spans for chunks crossing pages", () => {
    const chunks = chunkPages([
      { page: 1, text: "Short paragraph one." },
      { page: 2, text: "Short paragraph two." },
    ]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ pageStart: 1, pageEnd: 2 });
  });
});

describe("citation blocks", () => {
  it("cites table rows individually, with the header as its own block", () => {
    const blocks = citationBlocks("table", "| Plan | Fee |\n| --- | --- |\n| A | $1 |\n| B | $2 |");
    expect(blocks).toEqual(["| Plan | Fee |\n| --- | --- |", "| A | $1 |", "| B | $2 |"]);
  });
});

describe("DOCX HTML conversion", () => {
  it("keeps headings, lists and tables", () => {
    const md = htmlToMarkdown(
      "<h1>Policy</h1><p>Intro &amp; scope.</p><ul><li>One</li></ul><table><tr><td><p>Name</p></td><td><p>Days</p></td></tr><tr><td><p>Leave</p></td><td><p>25</p></td></tr></table>",
    );
    expect(md).toContain("# Policy");
    expect(md).toContain("Intro & scope.");
    expect(md).toContain("- One");
    expect(md).toContain("| Name | Days |\n| --- | --- |\n| Leave | 25 |");
  });
});

describe("helpers", () => {
  it("compacts page ranges", () => {
    expect(compactRanges([5, 1, 2, 3, 9])).toBe("1–3, 5, 9");
  });
});

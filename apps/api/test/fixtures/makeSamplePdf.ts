import { PDFDocument, StandardFonts } from "pdf-lib";

/** A small two-page PDF: prose on page 1, a fee table on page 2. Used by tests. */
export async function makeSamplePdf(opts: { monthlyFee: string; title?: string } = { monthlyFee: "$49" }): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const p1 = doc.addPage([612, 792]);
  p1.drawText(opts.title ?? "Acme Service Agreement", { x: 50, y: 720, size: 20, font: bold });
  const prose = [
    "This agreement describes the subscription between Acme Corp and the customer.",
    "Termination: either party may terminate with thirty days written notice.",
    "Support is provided on business days between 9am and 5pm Central European Time.",
  ];
  prose.forEach((line, i) => p1.drawText(line, { x: 50, y: 680 - i * 18, size: 11, font }));

  const p2 = doc.addPage([612, 792]);
  p2.drawText("Pricing Schedule", { x: 50, y: 720, size: 18, font: bold });
  const rows = [
    ["Plan", "Monthly fee", "Seats", "Storage"],
    ["Starter", opts.monthlyFee, "5", "10 GB"],
    ["Team", "$199", "25", "100 GB"],
    ["Enterprise", "$899", "250", "1 TB"],
    ["Overage", "$2 per seat", "-", "$5 per 10 GB"],
  ];
  const cols = [50, 200, 340, 440];
  rows.forEach((r, i) => r.forEach((cell, j) => p2.drawText(cell, { x: cols[j]!, y: 680 - i * 20, size: 11, font })));
  return Buffer.from(await doc.save());
}

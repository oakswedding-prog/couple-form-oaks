import assert from "node:assert/strict";
import test from "node:test";
import { deflateSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QuestionnaireAnswers, SubmissionRecord } from "../types/questionnaire.ts";
import {
  exportCheatSheetPdf,
  exportCoupleLetterPdf,
  exportEditorialBriefPdf,
  type PdfDownloadHandler,
} from "./exportBrief.ts";
import { synthesizeEditorialBrief } from "./editorialBriefGenerator.ts";
import { synthesizeCoupleLetter } from "./coupleLetterGenerator.ts";
import {
  parseCheatSheetDocument,
  synthesizeCheatSheet,
} from "./cheatSheetGenerator.ts";

function pngDataUrl(r: number, g: number, b: number): string {
  const crc32 = (input: Buffer) => {
    let crc = 0xffffffff;
    for (const value of input) {
      crc ^= value;
      for (let bit = 0; bit < 8; bit++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const typeBytes = Buffer.from(type, "ascii");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])));
    return Buffer.concat([length, typeBytes, data, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from([0, r, g, b, 255]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

function makeAnswers(
  overrides: Partial<QuestionnaireAnswers> = {}
): QuestionnaireAnswers {
  return {
    partner1: "Maya",
    partner2: "Leo",
    q10_people: { familyMembers: [], treeNotes: "" },
    ...overrides,
  } as QuestionnaireAnswers;
}

function makeSubmission(
  answers: QuestionnaireAnswers,
  overrides: Partial<SubmissionRecord> = {}
): SubmissionRecord {
  return {
    id: "pdf-export-test",
    displayId: "#013",
    partner1: "Maya",
    partner2: "Leo",
    weddingDate: "2027-12-26",
    phone: "+1 425 224 0777",
    email: "maya@example.test",
    submittedAt: "2026-12-02T00:00:00.000Z",
    answers,
    ...overrides,
  } as SubmissionRecord;
}

async function capturePdf(
  exportFile: (download: PdfDownloadHandler) => Promise<void>
) {
  let captured: { blob: Blob; filename: string } | undefined;
  await exportFile((blob, filename) => {
    captured = { blob, filename };
  });
  assert.ok(captured, "export should call its download handler");

  const outputDir = mkdtempSync(join(tmpdir(), "oaks-document-pdf-"));
  const pdfPath = join(outputDir, captured.filename);
  writeFileSync(pdfPath, Buffer.from(await captured.blob.arrayBuffer()));
  try {
    const text = execFileSync("pdftotext", [pdfPath, "-"], {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
    });
    const layoutText = execFileSync("pdftotext", ["-layout", pdfPath, "-"], {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
    });
    const info = execFileSync("pdfinfo", [pdfPath], {
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
    });
    const pageCount = Number(info.match(/^Pages:\s+(\d+)/m)?.[1] || 0);
    const imageList = execFileSync("pdfimages", ["-list", pdfPath], {
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
    });
    const imageCount = (imageList.match(/^\s*\d+\s+\d+\s+image\s+\d+\s+\d+/gm) || [])
      .length;
    return {
      filename: captured.filename,
      text,
      layoutText,
      pageCount,
      imageCount,
      bytes: readFileSync(pdfPath).length,
    };
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
}

function longPhrase(prefix: string, count: number, suffix: string) {
  return `${prefix} ${Array.from({ length: count }, (_, i) => `detail${i + 1}`).join(" ")} ${suffix}`;
}

test("Shoot Day Cheat Sheet PDF preserves all text and places both family sides in columns without photos", async () => {
  const people = Array.from({ length: 18 }, (_, index) => ({
    id: `person-${index + 1}`,
    name: `Family Person ${index + 1}`,
    relationship: index % 2 === 0 ? "Mother" : "Grandparent",
    side: index < 9 ? "bride" : "groom",
    mustCapture: true,
    ...(index < 4 ? { photoUrl: pngDataUrl(20 + index * 45, 80, 150) } : {}),
  }));
  const brideReference = pngDataUrl(220, 30, 40);
  const groomReference = pngDataUrl(20, 180, 70);
  const familyTree = pngDataUrl(60, 70, 230);
  const peopleLines = people
    .map((person, index) => {
      const side = index < 9 ? "Bride's Side:" : "Groom's Side:";
      const sideHeading = index === 0 || index === 9 ? `${side}\n` : "";
      return `${sideHeading}* ${person.name} — ${person.relationship}`;
    })
    .join("\n");
  const cheatSheet = [
    "Maya & Leo",
    "WEDDING DAY CHEAT SHEET",
    "01 — THE VIBE",
    "Natural · Candid · Joyful",
    longPhrase("Visual direction", 70, "VIBE_SENTINEL"),
    "02 — TOP PRIORITIES",
    ...Array.from({ length: 12 }, (_, i) => `* ${longPhrase(`Priority ${i + 1}`, 28, i === 11 ? "PRIORITY_LAST_SENTINEL" : "priority")}`),
    "03 — MUST-CAPTURE MOMENTS",
    ...Array.from({ length: 10 }, (_, i) => `* ${longPhrase(`Moment ${i + 1}`, 18, i === 9 ? "MOMENT_LAST_SENTINEL" : "moment")}`),
    "04 — IMPORTANT PEOPLE",
    peopleLines,
    longPhrase("Capture individual portraits and blessings", 45, "PEOPLE_NOTE_SENTINEL"),
    "05 — PLEASE AVOID",
    ...Array.from({ length: 8 }, (_, i) => `* ${longPhrase(`Avoid ${i + 1}`, 17, i === 7 ? "AVOID_LAST_SENTINEL" : "avoid")}`),
    "06 — WORKING WITH THE COUPLE",
    `Camera comfort: ${longPhrase("Comfort detail", 20, "COMFORT_SENTINEL")}`,
    `Direction: ${longPhrase("Direction detail", 20, "DIRECTION_SENTINEL")}`,
    `Before portraits: ${longPhrase("Portrait detail", 20, "BEFORE_SENTINEL")}`,
    `During the day: ${longPhrase("Day detail", 20, "DURING_SENTINEL")}`,
    "TECHNICAL NON-NEGOTIABLE",
    longPhrase("Audio and family requirements", 120, "TECHNICAL_LAST_SENTINEL"),
  ].join("\n");
  const answers = makeAnswers({
    q10_people: {
      familyMembers: people as any,
      treePhotoUrl: familyTree,
      treeNotes: longPhrase("Tree note", 24, "TREE_NOTES_SENTINEL"),
      brideSide: {
        photos: [{ id: "bride-ref", url: brideReference, caption: "Bride reference" }],
        notes: "",
      },
      groomSide: {
        photos: [{ id: "groom-ref", url: groomReference, caption: "Groom reference" }],
        notes: "",
      },
    },
  });
  const submission = makeSubmission(answers, { cheatSheet });

  const pdf = await capturePdf((download) =>
    exportCheatSheetPdf(submission, cheatSheet, download)
  );

  assert.match(pdf.filename, /_Shoot_Day_Cheat_Sheet\.pdf$/);
  assert.ok(pdf.pageCount > 1, `expected pagination, received ${pdf.pageCount} page(s)`);
  assert.ok(pdf.text.includes("BRIDE'S SIDE"));
  assert.ok(pdf.text.includes("GROOM'S SIDE"));
  assert.ok(pdf.text.includes("#013"));
  assert.ok(pdf.text.includes("Maya & Leo"));
  assert.ok(pdf.text.includes("Maya"));
  assert.ok(pdf.text.includes("Leo"));
  for (const person of people) {
    assert.ok(pdf.text.includes(person.name), `PDF must include ${person.name}`);
  }
  for (let index = 1; index <= 12; index++) {
    assert.ok(pdf.text.includes(`Priority ${index}`), `PDF must include Priority ${index}`);
  }
  for (let index = 1; index <= 10; index++) {
    assert.ok(pdf.text.includes(`Moment ${index}`), `PDF must include Moment ${index}`);
  }
  for (let index = 1; index <= 8; index++) {
    assert.ok(pdf.text.includes(`Avoid ${index}`), `PDF must include Avoid ${index}`);
  }
  for (const sentinel of [
    "PRIORITY_LAST_SENTINEL",
    "MOMENT_LAST_SENTINEL",
    "AVOID_LAST_SENTINEL",
    "Family Person 18",
    "PEOPLE_NOTE_SENTINEL",
    "DIRECTION_SENTINEL",
    "BEFORE_SENTINEL",
    "DURING_SENTINEL",
    "TREE_NOTES_SENTINEL",
    "TECHNICAL_LAST_SENTINEL",
  ]) {
    assert.ok(pdf.text.includes(sentinel), `PDF text must include ${sentinel}`);
  }
  for (const section of [
    "01 — THE VIBE",
    "02 — TOP PRIORITIES",
    "03 — MUST-CAPTURE MOMENTS",
    "04 — IMPORTANT PEOPLE",
    "05 — PLEASE AVOID",
    "06 — WORKING WITH THE COUPLE",
    "TECHNICAL NON-NEGOTIABLE",
  ]) {
    assert.ok(pdf.text.includes(section), `PDF must include section ${section}`);
  }
  const peoplePage = pdf.layoutText
    .split("\f")
    .find((page) => page.includes("BRIDE'S SIDE") && page.includes("GROOM'S SIDE"));
  assert.ok(peoplePage, "both family sides should appear together on a page");
  const sideBySideRow = peoplePage
    ?.split("\n")
    .find((line) => line.includes("Family Person 1") && line.includes("Family Person 10"));
  assert.ok(sideBySideRow, "bride's and groom's people should share horizontal rows");
  assert.equal(pdf.imageCount, 0, "the Shoot Day Cheat Sheet PDF is text-only");
  assert.ok(pdf.bytes > 5_000);
});

test("Couple Letter PDF flows long paragraphs across pages without exporting other documents", async () => {
  const answers = makeAnswers();
  const letter = [
    "THE COUPLE LETTER",
    "MAYA & LEO",
    "Our Understanding of Your Wedding",
    "01 — YOUR STORY & PERSONALITY",
    "This is a short introduction to the couple.",
    "OUR FINAL THOUGHT",
    longPhrase("LETTER_LONG_CONTENT", 2_200, "LETTER_LAST_SENTINEL"),
  ].join("\n\n");
  const submission = makeSubmission(answers, {
    coupleLetter: letter,
    editorialBrief: "EDITORIAL_DOCUMENT_MUST_NOT_APPEAR",
    cheatSheet: "CHEAT_SHEET_DOCUMENT_MUST_NOT_APPEAR",
  });

  const pdf = await capturePdf((download) =>
    exportCoupleLetterPdf(submission, letter, download)
  );

  assert.match(pdf.filename, /_Couple_Letter\.pdf$/);
  assert.ok(pdf.pageCount > 1);
  assert.ok(pdf.text.includes("THE COUPLE LETTER"));
  assert.ok(pdf.text.includes("#013"));
  assert.ok(pdf.text.includes("Maya & Leo"));
  assert.ok(pdf.text.includes("LETTER_LONG_CONTENT"));
  assert.ok(pdf.text.includes("LETTER_LAST_SENTINEL"));
  assert.ok(!pdf.text.includes("EDITORIAL_DOCUMENT_MUST_NOT_APPEAR"));
  assert.ok(!pdf.text.includes("CHEAT_SHEET_DOCUMENT_MUST_NOT_APPEAR"));
  assert.ok(pdf.bytes > 2_000);
});

test("Editorial button exports only the complete long Editorial Creative Brief", async () => {
  const answers = makeAnswers();
  const generated = synthesizeEditorialBrief(answers);
  const brief = `${generated}\n\n${longPhrase(
    "EDITORIAL_LONG_CONTENT",
    1_800,
    "EDITORIAL_LAST_SENTINEL"
  )}`;
  const submission = makeSubmission(answers, {
    editorialBrief: brief,
    coupleLetter: "COUPLE_LETTER_DOCUMENT_MUST_NOT_APPEAR",
    cheatSheet: "SHOOT_DAY_DOCUMENT_MUST_NOT_APPEAR",
  });

  const pdf = await capturePdf((download) =>
    exportEditorialBriefPdf(submission, brief, download)
  );

  assert.match(pdf.filename, /_Editorial_Creative_Brief\.pdf$/);
  assert.ok(pdf.pageCount > 1);
  assert.ok(pdf.text.includes("EDITORIAL CREATIVE BRIEF"));
  assert.ok(pdf.text.includes("#013"));
  assert.ok(pdf.text.includes("Maya & Leo"));
  assert.ok(pdf.text.includes("EDITORIAL_LONG_CONTENT"));
  assert.ok(pdf.text.includes("EDITORIAL_LAST_SENTINEL"));
  assert.ok(pdf.text.includes("Q27."));
  assert.ok(!pdf.text.includes("COUPLE_LETTER_DOCUMENT_MUST_NOT_APPEAR"));
  assert.ok(!pdf.text.includes("SHOOT_DAY_DOCUMENT_MUST_NOT_APPEAR"));
  assert.ok(pdf.bytes > 2_000);
});

test("normal-sized documents still produce non-empty PDFs", async () => {
  const answers = makeAnswers();
  const letter = synthesizeCoupleLetter(answers);
  const editorial = synthesizeEditorialBrief(answers);
  const cheatSheet = synthesizeCheatSheet(answers);
  const submission = makeSubmission(answers, {
    coupleLetter: letter,
    editorialBrief: editorial,
    cheatSheet,
  });
  const outputs = await Promise.all([
    capturePdf((download) => exportCoupleLetterPdf(submission, letter, download)),
    capturePdf((download) => exportEditorialBriefPdf(submission, editorial, download)),
    capturePdf((download) => exportCheatSheetPdf(submission, cheatSheet, download)),
  ]);

  assert.equal(outputs.length, 3);
  for (const pdf of outputs) {
    assert.ok(pdf.pageCount >= 1);
    assert.ok(pdf.bytes > 1_000);
    assert.ok(pdf.text.includes("Maya"));
    assert.ok(pdf.text.includes("Leo"));
  }
});

test("Shoot Day Cheat Sheet preserves non-negotiable bullets, blank lines, and studio notes in the PDF", async () => {
  const firstPoint = "I NEED golden hour pictures on the wedding day.";
  const secondPoint = "Bharat photos for the groom.";
  const firstNote = "The couple is checking whether the schedule can allow a golden-hour shoot.";
  const secondNote = "They will confirm as early as possible.";
  const cheatSheet = [
    "Maya & Leo",
    "WEDDING DAY CHEAT SHEET",
    "01 — THE VIBE",
    "Natural · Candid · Joyful",
    "A calm and joyful wedding.",
    "02 — TOP PRIORITIES",
    "* Include each person.",
    "03 — MUST-CAPTURE MOMENTS",
    "* Family portraits.",
    "04 — IMPORTANT PEOPLE",
    "Bride's Side:",
    "* Maya — Bride",
    "05 — PLEASE AVOID",
    "* Avoid staged moments.",
    "06 — WORKING WITH THE COUPLE",
    "Camera comfort: Comfortable",
    "Direction: Gentle",
    "Before portraits: Relaxed",
    "During the day: Candid",
    "TECHNICAL NON-NEGOTIABLE",
    `- ${firstPoint}`,
    `- ${secondPoint}`,
    "",
    "Notes from OAKS :",
    firstNote,
    secondNote,
  ].join("\n");
  const parsed = parseCheatSheetDocument(cheatSheet);
  assert.equal(
    parsed.technicalNonNegotiable,
    `- ${firstPoint}\n- ${secondPoint}\n\nNotes from OAKS :\n${firstNote}\n${secondNote}`
  );
  assert.deepEqual(parsed.technicalNonNegotiableLines, [
    { kind: "bullet", marker: "-", text: firstPoint },
    { kind: "bullet", marker: "-", text: secondPoint },
    { kind: "spacer" },
    { kind: "label", text: "Notes from OAKS :" },
    { kind: "paragraph", text: firstNote },
    { kind: "paragraph", text: secondNote },
  ]);

  const submission = makeSubmission(makeAnswers(), { cheatSheet });
  const pdf = await capturePdf((download) =>
    exportCheatSheetPdf(submission, cheatSheet, download)
  );
  const pdfLines = pdf.layoutText
    .split(/\f|\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const firstPointIndex = pdfLines.findIndex((line) => line === `- ${firstPoint}`);
  const secondPointIndex = pdfLines.findIndex((line) => line === `- ${secondPoint}`);
  const notesHeadingIndex = pdfLines.findIndex((line) => line === "Notes from OAKS :");
  const firstNoteIndex = pdfLines.findIndex((line) => line === firstNote);
  const secondNoteIndex = pdfLines.findIndex((line) => line === secondNote);

  assert.ok(firstPointIndex >= 0, "the first point should appear as a separate PDF line");
  assert.ok(secondPointIndex > firstPointIndex, "the second point should follow on its own line");
  assert.ok(notesHeadingIndex > secondPointIndex, "the studio-note heading should remain distinct");
  assert.ok(firstNoteIndex > notesHeadingIndex, "the first studio note should remain below its heading");
  assert.ok(secondNoteIndex > firstNoteIndex, "each extra note should remain on a separate line");
});

test("a malformed family photo field does not block the text-only cheat-sheet PDF", async () => {
  const personName = "Person With Missing Photo";
  const answers = makeAnswers({
    q10_people: {
      familyMembers: [
        {
          id: "broken-photo-person",
          name: personName,
          relationship: "Mother",
          side: "bride",
          mustCapture: true,
          photoUrl: "data:image/avif,not-a-valid-image",
        } as any,
      ],
      treeNotes: "",
    },
  });
  const cheatSheet = [
    "Maya & Leo",
    "WEDDING DAY CHEAT SHEET",
    "01 — THE VIBE",
    "Natural · Candid · Joyful",
    "A calm and joyful wedding.",
    "02 — TOP PRIORITIES",
    "* Include each person.",
    "03 — MUST-CAPTURE MOMENTS",
    "* Family portraits.",
    "04 — IMPORTANT PEOPLE",
    "Bride's Side:",
    `* ${personName} — Mother`,
    "05 — PLEASE AVOID",
    "* Avoid staged moments.",
    "06 — WORKING WITH THE COUPLE",
    "Camera comfort: Comfortable",
    "Direction: Gentle",
    "Before portraits: Relaxed",
    "During the day: Candid",
  ].join("\n");
  const submission = makeSubmission(answers, { cheatSheet });
  let downloaded = false;

  const pdf = await capturePdf((download) =>
    exportCheatSheetPdf(submission, cheatSheet, (blob, filename) => {
      downloaded = true;
      download(blob, filename);
    })
  );

  assert.equal(downloaded, true, "the complete PDF should still download");
  assert.ok(pdf.text.includes(personName));
  assert.ok(pdf.text.includes("Mother"));
  assert.equal(pdf.imageCount, 0, "the invalid photo is omitted rather than breaking the file");
  assert.ok(pdf.bytes > 1_000);
});

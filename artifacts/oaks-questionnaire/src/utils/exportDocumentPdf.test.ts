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
import { normalizeImageDataUrlForPdf } from "./imageLoader.ts";
import { synthesizeEditorialBrief } from "./editorialBriefGenerator.ts";
import { synthesizeCoupleLetter } from "./coupleLetterGenerator.ts";
import { synthesizeCheatSheet } from "./cheatSheetGenerator.ts";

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

function installWebpCanvasMocks() {
  const globals = globalThis as any;
  const previousImage = globals.Image;
  const previousDocument = globals.document;
  const state: {
    canvasWidthAtEncoding?: number;
    canvasHeightAtEncoding?: number;
    mimeType?: string;
    quality?: number;
  } = {};
  const convertedImage = pngDataUrl(60, 100, 180);
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      fillStyle: "",
      fillRect: () => {},
      drawImage: () => {},
    }),
    toDataURL: (mimeType: string, quality: number) => {
      state.canvasWidthAtEncoding = canvas.width;
      state.canvasHeightAtEncoding = canvas.height;
      state.mimeType = mimeType;
      state.quality = quality;
      return convertedImage;
    },
  };
  globals.Image = class {
    naturalWidth = 1800;
    naturalHeight = 900;
    width = 1800;
    height = 900;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_value: string) {
      this.onload?.();
    }
  };
  globals.document = {
    createElement: (tagName: string) => {
      assert.equal(tagName, "canvas");
      return canvas;
    },
  };

  return {
    state,
    convertedImage,
    restore() {
      if (previousImage === undefined) delete globals.Image;
      else globals.Image = previousImage;
      if (previousDocument === undefined) delete globals.document;
      else globals.document = previousDocument;
    },
  };
}

test("Shoot Day Cheat Sheet PDF paginates all content and embeds all available family photos", async () => {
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
  assert.ok(pdf.imageCount >= 7, `expected all 7 family images, got ${pdf.imageCount}`);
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

test("a malformed family photo falls back to the name row and preserves the complete PDF", async () => {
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

test("WebP family photos are normalized to a PDF-safe image before export", async () => {
  const browserMocks = installWebpCanvasMocks();
  try {
    const converted = await normalizeImageDataUrlForPdf(
      "data:image/webp;base64,legacy-webp-bytes",
      600
    );
    assert.equal(converted, browserMocks.convertedImage);
    assert.equal(browserMocks.state.mimeType, "image/jpeg");
    assert.equal(browserMocks.state.quality, 0.88);
    assert.equal(browserMocks.state.canvasWidthAtEncoding, 600);
    assert.equal(browserMocks.state.canvasHeightAtEncoding, 300);

    const personName = "Legacy WebP Person";
    const answers = makeAnswers({
      q10_people: {
        familyMembers: [
          {
            id: "webp-person",
            name: personName,
            relationship: "Mother",
            side: "bride",
            mustCapture: true,
            photoUrl: "data:image/webp;base64,legacy-webp-bytes",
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
      "* Family first.",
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
    const pdf = await capturePdf((download) =>
      exportCheatSheetPdf(submission, cheatSheet, download)
    );

    assert.ok(pdf.text.includes(personName));
    assert.equal(pdf.imageCount, 1);
  } finally {
    browserMocks.restore();
  }
});

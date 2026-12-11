/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { SubmissionRecord } from "../types/questionnaire.ts";
import type { jsPDF } from "jspdf";
import { STUDIO_NAME } from "../constants.ts";
import {
  isOutdatedEditorialBrief,
  synthesizeEditorialBrief,
} from "./editorialBriefGenerator.ts";
import {
  synthesizeInterviewQuestions,
  parseInterviewDocument,
} from "./interviewQuestionsGenerator.ts";
import {
  synthesizeCheatSheet,
  parseCheatSheetDocument,
} from "./cheatSheetGenerator.ts";
import { upgradeCoupleLetterIfNeeded } from "./coupleLetterGenerator.ts";
import {
  loadImageAsDataUrl,
  loadImageAsUint8Array,
} from "./imageLoader.ts";
import {
  getRoleAwareQ10People,
  getRoleAwareWardrobe,
} from "./partnerRoles.ts";
import { getGroupedDecorEvents } from "./decorEvents.ts";
import {
  hasUnresolvedMediaPaths,
  resolveSubmissionMedia,
} from "../lib/submissions.ts";
import {
  getLabelledOverlayDisplay,
  hasSplitOverlayAnswers,
  OverlayFieldKey,
} from "./splitModeHelpers.ts";
import {
  getVisibleQuestionCount,
  getVisibleQuestionNumber,
  isLegacyQuestionnaire,
  isPhaseTwoQuestionnaire,
} from "../config/questionnaireContent.ts";

function questionHeading(
  answers: SubmissionRecord["answers"],
  step: number,
  title: string,
): string {
  return `Q${getVisibleQuestionNumber(step, answers)}. ${title}`;
}

function questionNumber(answers: SubmissionRecord["answers"], step: number): number {
  return getVisibleQuestionNumber(step, answers);
}

function formatSplitTextForExport(
  answers: SubmissionRecord["answers"],
  key: OverlayFieldKey,
  legacyText: string,
  separator: string = "\n"
): string {
  const disp = getLabelledOverlayDisplay(answers, key);
  if (!disp.isSplit) return legacyText;
  return [
    `${disp.partnerALabel}: ${disp.partnerAValue || "Not answered"}`,
    `${disp.partnerBLabel}: ${disp.partnerBValue || "Not answered"}`,
  ].join(separator);
}

function getAllQ27ImagesForExport(answers: SubmissionRecord["answers"]): string[] {
  const urls: string[] = [];
  if (hasSplitOverlayAnswers(answers, "q23_oneLastThing")) {
    urls.push(...(answers.partnerAnswers?.partnerA?.q23_oneLastThing?.images || []));
    urls.push(...(answers.partnerAnswers?.partnerB?.q23_oneLastThing?.images || []));
  }
  urls.push(...(answers.q23_oneLastThing?.images || []));
  return Array.from(new Set(urls.filter(Boolean)));
}

async function ensureExportMediaResolved(
  submission: SubmissionRecord
): Promise<SubmissionRecord> {
  if (!hasUnresolvedMediaPaths(submission)) return submission;
  try {
    return await resolveSubmissionMedia(submission);
  } catch {
    return submission;
  }
}

/**
 * Downloads a binary blob as a named file in the browser.
 */
function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export type PdfDownloadHandler = (blob: Blob, filename: string) => void;

function safeDownloadFilename(base: string, extension: "pdf" | "docx") {
  return `${base.replace(/[^a-zA-Z0-9_-]/g, "_")}.${extension}`;
}

function savePdf(
  doc: jsPDF,
  filename: string,
  download: PdfDownloadHandler = downloadBlob
) {
  download(doc.output("blob") as Blob, filename);
}

interface PdfFlowOptions {
  fontStyle?: "normal" | "bold" | "italic" | "bolditalic";
  fontSize?: number;
  lineHeight?: number;
  color?: [number, number, number];
  after?: number;
}

interface PdfSectionLayout {
  before?: number;
  after?: number;
  keepWith?: number;
}

interface PdfBulletLayout {
  fontSize?: number;
  lineHeight?: number;
  after?: number;
  marker?: string;
}

class PdfTextFlow {
  y: number;

  constructor(
    private readonly doc: jsPDF,
    private readonly documentLabel: string,
    private readonly coupleTitle: string,
    readonly left: number,
    readonly width: number,
    startY: number,
    private readonly bottom = 276
  ) {
    this.y = startY;
  }

  private addContinuationHeader() {
    this.doc.addPage();
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(8);
    this.doc.setTextColor(176, 141, 87);
    this.doc.text(`${STUDIO_NAME.toUpperCase()} · ${this.documentLabel.toUpperCase()}`, this.left, 12);
    this.doc.setFont("helvetica", "normal");
    this.doc.setTextColor(90, 90, 90);
    this.doc.text(this.coupleTitle, this.left + this.width, 12, { align: "right" });
    this.doc.setDrawColor(229, 221, 210);
    this.doc.line(this.left, 16, this.left + this.width, 16);
    this.y = 24;
  }

  ensureRoom(height: number) {
    if (this.y + height <= this.bottom) return;
    this.addContinuationHeader();
  }

  space(height = 2.5) {
    if (height <= 0) return;
    this.ensureRoom(height);
    this.y += height;
  }

  section(
    title: string,
    fill: [number, number, number] = [250, 248, 245],
    text: [number, number, number] = [176, 141, 87],
    layout: PdfSectionLayout = {}
  ) {
    const before = layout.before ?? 0;
    const after = layout.after ?? 3;
    this.y += before;
    const reserveHeight =
      layout.keepWith === undefined ? 20 : 14 + layout.keepWith;
    this.ensureRoom(reserveHeight);
    this.doc.setFillColor(...fill);
    this.doc.setDrawColor(229, 221, 210);
    this.doc.roundedRect(this.left, this.y, this.width, 9, 1.5, 1.5, "FD");
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(9);
    this.doc.setTextColor(...text);
    this.doc.text(title, this.left + 3, this.y + 6);
    this.y += 9 + after;
  }

  heading(text: string) {
    this.ensureRoom(9);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(10.5);
    this.doc.setTextColor(176, 141, 87);
    this.doc.text(text, this.left, this.y + 3);
    this.y += 8;
  }

  wrapped(text: string, options: PdfFlowOptions = {}) {
    if (!text) return;
    const {
      fontStyle = "normal",
      fontSize = 9,
      lineHeight = 4.5,
      color = [45, 45, 45],
      after = 2,
    } = options;
    this.doc.setFont("helvetica", fontStyle);
    this.doc.setFontSize(fontSize);
    this.doc.setTextColor(...color);
    const lines = this.doc.splitTextToSize(text, this.width);
    for (const line of lines) {
      this.ensureRoom(lineHeight);
      this.doc.text(line, this.left, this.y);
      this.y += lineHeight;
    }
    this.y += after;
  }

  bullet(text: string, layout: PdfBulletLayout = {}) {
    const fontSize = layout.fontSize ?? 8.8;
    const lineHeight = layout.lineHeight ?? 4.3;
    const after = layout.after ?? 1.2;
    const marker = layout.marker ?? "•";
    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(fontSize);
    this.doc.setTextColor(40, 40, 40);
    const lines = this.doc.splitTextToSize(text, this.width - 6);
    lines.forEach((line: string, index: number) => {
      this.ensureRoom(lineHeight);
      this.doc.setTextColor(index === 0 ? 176 : 55, index === 0 ? 141 : 55, index === 0 ? 87 : 55);
      this.doc.text(index === 0 ? marker : "", this.left + 1, this.y);
      this.doc.setTextColor(40, 40, 40);
      this.doc.text(line, this.left + 5, this.y);
      this.y += lineHeight;
    });
    this.y += after;
  }

  peopleColumns(
    title: string,
    bridePeople: { name: string; relationship: string }[],
    groomPeople: { name: string; relationship: string }[],
    sharedPeople: { name: string; relationship: string }[] = [],
    brideRoleLabel = "Bride",
    groomRoleLabel = "Groom"
  ) {
    const columnGap = 8;
    const columnWidth = (this.width - columnGap) / 2;
    const lineHeight = 5;
    const rowGap = 2.5;
    const leftX = this.left;
    const rightX = this.left + columnWidth + columnGap;

    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(8.8);
    const measure = (person: { name: string; relationship: string }, width: number) => {
      const text = `${person.name}${person.relationship ? ` — ${person.relationship}` : ""}`;
      return this.doc.splitTextToSize(text, width - 7) as string[];
    };
    const sideHeight = (people: { name: string; relationship: string }[]) =>
      people.reduce((total, person) => total + measure(person, columnWidth).length * lineHeight + rowGap, 0);
    const sharedHeight = sharedPeople.reduce(
      (total, person) => total + measure(person, this.width).length * lineHeight + rowGap,
      0
    );
    const contentHeight = 10 + Math.max(sideHeight(bridePeople), sideHeight(groomPeople)) +
      (sharedPeople.length ? 11 + sharedHeight : 0);
    const maxFreshPageHeight = this.bottom - 24 - 20;

    this.section(
      title,
      [250, 248, 245],
      [176, 141, 87],
      { before: 4, after: 5, keepWith: Math.min(contentHeight, maxFreshPageHeight) }
    );

    const drawSideHeadings = () => {
      this.doc.setFont("helvetica", "bold");
      this.doc.setFontSize(8.2);
      this.doc.setTextColor(140, 112, 67);
      this.doc.text(`${brideRoleLabel.toUpperCase()}'S SIDE`, leftX, this.y + 3);
      this.doc.text(`${groomRoleLabel.toUpperCase()}'S SIDE`, rightX, this.y + 3);
      this.doc.setDrawColor(229, 221, 210);
      this.doc.line(leftX, this.y + 5, leftX + columnWidth, this.y + 5);
      this.doc.line(rightX, this.y + 5, rightX + columnWidth, this.y + 5);
      this.y += 9;
    };
    drawSideHeadings();

    const rowCount = Math.max(bridePeople.length, groomPeople.length);
    for (let index = 0; index < rowCount; index++) {
      const bride = bridePeople[index];
      const groom = groomPeople[index];
      const brideLines = bride ? measure(bride, columnWidth) : [];
      const groomLines = groom ? measure(groom, columnWidth) : [];
      const rowHeight = Math.max(brideLines.length, groomLines.length) * lineHeight + rowGap;
      const pageBefore = this.doc.getNumberOfPages();
      this.ensureRoom(rowHeight);
      if (this.doc.getNumberOfPages() !== pageBefore) drawSideHeadings();

      const drawLines = (lines: string[], x: number) => {
        lines.forEach((line, lineIndex) => {
          this.doc.setFont("helvetica", "normal");
          this.doc.setFontSize(8.8);
          this.doc.setTextColor(lineIndex === 0 ? 176 : 55, lineIndex === 0 ? 141 : 55, lineIndex === 0 ? 87 : 55);
          this.doc.text(lineIndex === 0 ? "•" : "", x + 1, this.y);
          this.doc.setTextColor(40, 40, 40);
          this.doc.text(line, x + 5, this.y);
          this.y += lineHeight;
        });
      };

      const rowStart = this.y;
      drawLines(brideLines, leftX);
      const brideEnd = this.y;
      this.y = rowStart;
      drawLines(groomLines, rightX);
      this.y = rowStart + rowHeight;
      if (brideEnd > this.y) this.y = brideEnd;
    }

    if (sharedPeople.length) {
      this.y += 4;
      this.ensureRoom(14);
      this.doc.setFont("helvetica", "bold");
      this.doc.setFontSize(8.2);
      this.doc.setTextColor(140, 112, 67);
      this.doc.text("SHARED / SPECIAL PRIORITY", this.left, this.y + 3);
      this.doc.setDrawColor(229, 221, 210);
      this.doc.line(this.left, this.y + 5, this.left + this.width, this.y + 5);
      this.y += 9;
      sharedPeople.forEach((person) => {
        this.bullet(
          `${person.name}${person.relationship ? ` — ${person.relationship}` : ""}`,
          { fontSize: 8.8, lineHeight, after: rowGap }
        );
      });
    }
  }
}

function addPdfFooters(doc: jsPDF, label: string, left: number, width: number) {
  const pageCount = doc.getNumberOfPages();
  for (let page = 1; page <= pageCount; page++) {
    doc.setPage(page);
    doc.setDrawColor(229, 221, 210);
    doc.setLineWidth(0.3);
    doc.line(left, 284, left + width, 284);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.setTextColor(120, 115, 105);
    doc.text(`${STUDIO_NAME} · ${label}`, left, 289);
    doc.text(`${page} / ${pageCount}`, left + width, 289, { align: "right" });
  }
}

function addDocumentHeader(
  doc: jsPDF,
  documentLabel: string,
  title: string,
  subtitle: string,
  displayId: string | undefined,
  left: number,
  width: number,
  titleFontSize = 20
) {
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(176, 141, 87);
  doc.text(`${STUDIO_NAME.toUpperCase()} · ${documentLabel.toUpperCase()}`, left, 18);
  if (displayId) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(100, 100, 100);
    doc.text(displayId, left + width, 18, { align: "right" });
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(titleFontSize);
  doc.setTextColor(26, 26, 26);
  doc.text(title, left, 29);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(100, 100, 100);
  doc.text(subtitle, left, 36);
  doc.setDrawColor(26, 26, 26);
  doc.setLineWidth(0.5);
  doc.line(left, 41, left + width, 41);
}

/**
 * Export submission as branded PDF using jsPDF
 */
export async function exportToPdf(rawSubmission: SubmissionRecord) {
  const [submission, { jsPDF }] = await Promise.all([
    ensureExportMediaResolved(rawSubmission),
    import("jspdf"),
  ]);
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });

  const p1 = submission.partner1 || "Partner 1";
  const p2 = submission.partner2 || "Partner 2";
  const title = `${p1} & ${p2}`;
  const displayLabel = submission.displayId || "OAKS";
  const filename = safeDownloadFilename(
    `${displayLabel}_${p1}_${p2}_OAKS_Brief`,
    "pdf"
  );

  let y = 18;
  const left = 16;
  const pageWidth = 210;
  const contentWidth = 178;

  // Header
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(176, 141, 87); // Gold #B08D57
  doc.text(`${STUDIO_NAME.toUpperCase()} · SHOOT DAY CHEAT SHEET`, left, y);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(100, 100, 100);
  doc.text(submission.displayId || "Unnumbered", pageWidth - left - 22, y);

  y += 8;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(22);
  doc.setTextColor(26, 26, 26);
  doc.text(title, left, y);

  y += 6;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(70, 70, 70);
  const weddingStr = submission.weddingDate
    ? `Wedding Date: ${submission.weddingDate}`
    : "Wedding Date: TBD";
  const contactStr = [submission.phone, submission.email].filter(Boolean).join("  ·  ");
  doc.text(`${weddingStr}  |  ${contactStr}`, left, y);

  y += 4;
  doc.setDrawColor(26, 26, 26);
  doc.setLineWidth(0.6);
  doc.line(left, y, left + contentWidth, y);

  y += 8;

  // PAGE 1: SHOOT DAY CHEAT SHEET (30–60s Crew Production Cue Sheet)
  const isOutdatedCheatSheet = Boolean(
    !submission.cheatSheet ||
      submission.cheatSheet.includes("Who will cry first:") ||
      submission.cheatSheet.includes("Camera Versatility:") ||
      submission.cheatSheet.includes("Quiet Notes & Surprises") ||
      !submission.cheatSheet.includes("01 — THE VIBE") ||
      !submission.cheatSheet.includes("02 — TOP PRIORITIES") ||
      (isPhaseTwoQuestionnaire(submission.answers) &&
        !submission.cheatSheet.includes("07 — COUPLE CONTACTS & VENDORS"))
  );
  const cheatSheetText = isOutdatedCheatSheet
    ? synthesizeCheatSheet(submission.answers)
    : submission.cheatSheet!;
  const cheatSheetDoc = parseCheatSheetDocument(
    cheatSheetText,
    p1,
    p2,
    submission.answers
  );
  const cheatSheetPeopleLabels = getRoleAwareQ10People(submission.answers);

  // 01 — THE VIBE (Across Top)
  doc.setFillColor(250, 248, 245);
  doc.rect(left, y, contentWidth, 20, "F");
  doc.setDrawColor(229, 221, 210);
  doc.rect(left, y, contentWidth, 20, "D");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(176, 141, 87);
  doc.text("01 — THE VIBE", left + 3.5, y + 4.5);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(26, 26, 26);
  doc.text(cheatSheetDoc.vibeWords, left + 38, y + 4.5);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(45, 45, 45);
  const vibeWrapped = doc.splitTextToSize(cheatSheetDoc.vibeDescription, contentWidth - 7);
  doc.text(vibeWrapped, left + 3.5, y + 9.5);
  y += 23;

  // Left & Right Columns
  const colW = 86;
  const colGap = 6;
  const col2X = left + colW + colGap;
  const colStartY = y;

  // LEFT COL: 02 - TOP PRIORITIES & 05 - PLEASE AVOID
  let leftY = colStartY;

  // 02 - TOP PRIORITIES
  doc.setFillColor(250, 248, 245);
  doc.rect(left, leftY, colW, 46, "F");
  doc.setDrawColor(229, 221, 210);
  doc.rect(left, leftY, colW, 46, "D");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(176, 141, 87);
  doc.text("02 — TOP PRIORITIES", left + 3.5, leftY + 4.5);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(40, 40, 40);
  let pY = leftY + 9.5;
  cheatSheetDoc.topPriorities.slice(0, 4).forEach((item) => {
    const wrapped = doc.splitTextToSize(`• ${item}`, colW - 6);
    doc.text(wrapped, left + 3.5, pY);
    pY += wrapped.length * 3.4 + 1.2;
  });
  leftY += 49;

  // 05 - PLEASE AVOID
  doc.setFillColor(254, 242, 242);
  doc.rect(left, leftY, colW, 46, "F");
  doc.setDrawColor(254, 202, 202);
  doc.rect(left, leftY, colW, 46, "D");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(185, 28, 28);
  doc.text("05 — PLEASE AVOID", left + 3.5, leftY + 4.5);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(50, 20, 20);
  let aY = leftY + 9.5;
  cheatSheetDoc.pleaseAvoid.slice(0, 4).forEach((item) => {
    const wrapped = doc.splitTextToSize(`✕ ${item}`, colW - 6);
    doc.text(wrapped, left + 3.5, aY);
    aY += wrapped.length * 3.4 + 1.2;
  });
  leftY += 49;

  // RIGHT COL: 03 - MUST-CAPTURE & 04 - IMPORTANT PEOPLE
  let rightY = colStartY;

  // 03 - MUST-CAPTURE MOMENTS
  doc.setFillColor(250, 248, 245);
  doc.rect(col2X, rightY, colW, 46, "F");
  doc.setDrawColor(229, 221, 210);
  doc.rect(col2X, rightY, colW, 46, "D");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(176, 141, 87);
  doc.text("03 — MUST-CAPTURE MOMENTS", col2X + 3.5, rightY + 4.5);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(40, 40, 40);
  let mY = rightY + 9.5;
  cheatSheetDoc.mustCaptureMoments.slice(0, 5).forEach((item) => {
    const wrapped = doc.splitTextToSize(`* ${item}`, colW - 6);
    doc.text(wrapped, col2X + 3.5, mY);
    mY += wrapped.length * 3.3 + 1;
  });
  rightY += 49;

  // 04 - IMPORTANT PEOPLE
  doc.setFillColor(250, 248, 245);
  doc.rect(col2X, rightY, colW, 46, "F");
  doc.setDrawColor(229, 221, 210);
  doc.rect(col2X, rightY, colW, 46, "D");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(176, 141, 87);
  doc.text("04 — IMPORTANT PEOPLE", col2X + 3.5, rightY + 4.5);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(40, 40, 40);
  let famY = rightY + 9.5;
  cheatSheetDoc.importantPeople.slice(0, 5).forEach((p) => {
    const sidePrefix =
      p.side === "bride"
        ? `[${cheatSheetPeopleLabels.brideRoleLabel}] `
        : p.side === "groom"
        ? `[${cheatSheetPeopleLabels.groomRoleLabel}] `
        : "";
    doc.text(`• ${sidePrefix}${p.name} — ${p.relationship}`, col2X + 3.5, famY);
    famY += 3.8;
  });
  doc.setFont("helvetica", "italic");
  doc.setFontSize(6.8);
  doc.setTextColor(80, 80, 80);
  const noteWrapped = doc.splitTextToSize(cheatSheetDoc.importantPeopleNote, colW - 6);
  doc.text(noteWrapped, col2X + 3.5, famY + 1.5);
  rightY += 49;

  y = Math.max(leftY, rightY) + 1;

  // 06 — WORKING WITH THE COUPLE (Across bottom)
  doc.setFillColor(250, 248, 245);
  doc.rect(left, y, contentWidth, 22, "F");
  doc.setDrawColor(229, 221, 210);
  doc.rect(left, y, contentWidth, 22, "D");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(176, 141, 87);
  doc.text("06 — WORKING WITH THE COUPLE", left + 3.5, y + 4.5);

  let workX = left + 3.5;
  const workCellW = (contentWidth - 7) / Math.max(1, cheatSheetDoc.workingWithCouple.length);
  cheatSheetDoc.workingWithCouple.forEach((w) => {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.8);
    doc.setTextColor(176, 141, 87);
    doc.text(w.label, workX, y + 9.5);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.2);
    doc.setTextColor(30, 30, 30);
    const valWrapped = doc.splitTextToSize(w.value, workCellW - 3);
    doc.text(valWrapped, workX, y + 13.5);
    workX += workCellW;
  });
  y += 25;

  // TECHNICAL NON-NEGOTIABLE (if present)
  if (cheatSheetDoc.technicalNonNegotiable) {
    doc.setFillColor(255, 249, 238);
    doc.rect(left, y, contentWidth, 14, "F");
    doc.setDrawColor(176, 141, 87);
    doc.setLineWidth(0.4);
    doc.rect(left, y, contentWidth, 14, "D");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(176, 141, 87);
    doc.text("TECHNICAL NON-NEGOTIABLE", left + 3.5, y + 4.5);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(26, 26, 26);
    const techWrapped = doc.splitTextToSize(cheatSheetDoc.technicalNonNegotiable, contentWidth - 7);
    doc.text(techWrapped, left + 3.5, y + 9);
  }

  // PAGE 2: THE COUPLE LETTER — OUR UNDERSTANDING OF YOUR WEDDING
  const { letter: coupleLetterText } = upgradeCoupleLetterIfNeeded(
    submission.coupleLetter,
    submission.answers
  );
  doc.addPage();
  y = 20;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(176, 141, 87);
  doc.text(`${STUDIO_NAME.toUpperCase()} · THE COUPLE LETTER`, left, y);

  y += 7;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.setTextColor(26, 26, 26);
  doc.text("Our Understanding of Your Wedding", left, y);

  y += 5;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(100, 100, 100);
  doc.text(`A personalized message from OAKS Wedding for ${title}`, left, y);

  y += 4;
  doc.setDrawColor(229, 221, 210);
  doc.setLineWidth(0.4);
  doc.line(left, y, left + contentWidth, y);
  y += 8;

  const letterLines = coupleLetterText.split("\n");
  letterLines.forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      y += 2.5;
      return;
    }
    const isSectionHeading = /^\d{2}\s*—/.test(trimmed) || trimmed.startsWith("### ");
    if (isSectionHeading) {
      if (y > 255) {
        doc.addPage();
        y = 20;
      }
      y += 3;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(10.5);
      doc.setTextColor(176, 141, 87);
      doc.text(trimmed.replace(/^###\s+/, ""), left, y);
      y += 5.5;
    } else if (
      trimmed.startsWith("THE COUPLE LETTER") ||
      trimmed.startsWith("---") ||
      trimmed.includes("====") ||
      trimmed.startsWith("Our Understanding of Your Wedding") ||
      trimmed === `${p1.toUpperCase()} & ${p2.toUpperCase()}`
    ) {
      // skip repeated banner headers
    } else {
      if (y > 268) {
        doc.addPage();
        y = 20;
      }
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8.5);
      doc.setTextColor(45, 45, 45);
      const wrapped = doc.splitTextToSize(trimmed, contentWidth);
      doc.text(wrapped, left, y);
      y += wrapped.length * 4.2 + 2;
    }
  });

  // PAGE 3: EDITORIAL CREATIVE BRIEF
  const briefText = isOutdatedEditorialBrief(submission.editorialBrief, submission.answers)
    ? synthesizeEditorialBrief(submission.answers)
    : (submission.editorialBrief as string);
  doc.addPage();
  y = 20;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(176, 141, 87);
  doc.text(`${STUDIO_NAME.toUpperCase()} · EDITORIAL CREATIVE BRIEF`, left, y);

  y += 7;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.setTextColor(26, 26, 26);
  doc.text(`The Couple Story & Creative Direction`, left, y);

  y += 5;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(100, 100, 100);
  doc.text(`${title} · All ${getVisibleQuestionCount(submission.answers)} questionnaire answers summarised across ${isPhaseTwoQuestionnaire(submission.answers) ? 7 : 6} chapters`, left, y);

  y += 4;
  doc.setDrawColor(229, 221, 210);
  doc.setLineWidth(0.4);
  doc.line(left, y, left + contentWidth, y);
  y += 8;

  const briefLines = briefText.split("\n");
  briefLines.forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      y += 2;
      return;
    }
    const isChapterHeading =
      /^CHAPTER\s+\d+/i.test(trimmed) ||
      /^\d{2}\s*—/.test(trimmed) ||
      trimmed === "THE FINAL THOUGHT" ||
      trimmed.startsWith("### ");
    const isQuestionHeading = /^Q\d{2}\.\s+/.test(trimmed);

    if (isChapterHeading) {
      if (y > 255) {
        doc.addPage();
        y = 20;
      }
      y += 3.5;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(10.5);
      doc.setTextColor(176, 141, 87);
      doc.text(trimmed.replace(/^###\s+/, ""), left, y);
      y += 5.5;
    } else if (isQuestionHeading) {
      if (y > 262) {
        doc.addPage();
        y = 20;
      }
      y += 1.5;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(9);
      doc.setTextColor(26, 26, 26);
      const wrappedQ = doc.splitTextToSize(trimmed, contentWidth);
      doc.text(wrappedQ, left, y);
      y += wrappedQ.length * 4.2 + 1;
    } else if (
      trimmed.startsWith("OAKS WEDDING") ||
      trimmed.startsWith("---") ||
      trimmed.includes("====") ||
      trimmed.startsWith("EDITORIAL CREATIVE BRIEF") ||
      trimmed === "THE COUPLE STORY & WEDDING BRIEF" ||
      trimmed === `${p1.toUpperCase()} & ${p2.toUpperCase()}`
    ) {
      // skip title banner lines and divider bars
    } else {
      if (y > 268) {
        doc.addPage();
        y = 20;
      }
      const isNotProvided = trimmed === "- Not provided" || trimmed === "Not provided";
      doc.setFont("helvetica", isNotProvided ? "italic" : "normal");
      doc.setFontSize(8.5);
      doc.setTextColor(isNotProvided ? 130 : 45, isNotProvided ? 125 : 45, isNotProvided ? 118 : 45);
      const wrapped = doc.splitTextToSize(trimmed, contentWidth - 4);
      doc.text(wrapped, left + 2, y);
      y += wrapped.length * 4 + 1.5;
    }
  });

  // PAGE 3: 11 COUPLE INTERVIEW & TESTIMONIAL QUESTIONS
  const isOutdatedInterviewV1 = Boolean(
    submission.interviewQuestions &&
      (submission.interviewQuestions.includes("rushing through your chest") ||
        submission.interviewQuestions.includes("eyes tell you that words never could") ||
        submission.interviewQuestions.includes("mean to your souls") ||
        submission.interviewQuestions.includes("paths first crossed ("))
  );
  const interviewText = (!submission.interviewQuestions || isOutdatedInterviewV1)
    ? synthesizeInterviewQuestions(submission.answers)
    : submission.interviewQuestions;
  const interviewDoc = parseInterviewDocument(interviewText, p1, p2);
  doc.addPage();
  y = 20;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(176, 141, 87);
  doc.text(`${STUDIO_NAME.toUpperCase()} · 11 TESTIMONIAL & INTERVIEW QUESTIONS`, left, y);

  y += 7;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.setTextColor(26, 26, 26);
  doc.text(`Videographer Interview Cue Sheet`, left, y);

  y += 5;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(100, 100, 100);
  doc.text(`${title} · On-day prompts for emotional & candid soundbites`, left, y);

  y += 4;
  doc.setDrawColor(229, 221, 210);
  doc.setLineWidth(0.4);
  doc.line(left, y, left + contentWidth, y);
  y += 8;

  interviewDoc.questions.forEach((q) => {
    if (y > 255) {
      doc.addPage();
      y = 20;
    }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(176, 141, 87);
    doc.text(`Q${String(q.number).padStart(2, "0")} — ${q.title}  [Ask: ${q.askTarget}]`, left, y);
    y += 4.5;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 30, 30);
    const qWrapped = doc.splitTextToSize(`"${q.question}"`, contentWidth - 4);
    doc.text(qWrapped, left + 2, y);
    y += qWrapped.length * 4 + 1.5;

    if (q.followUp) {
      doc.setFont("helvetica", "italic");
      doc.setFontSize(7.5);
      doc.setTextColor(110, 100, 90);
      const fWrapped = doc.splitTextToSize(`Follow-up cue: "${q.followUp}"`, contentWidth - 6);
      doc.text(fWrapped, left + 4, y);
      y += fWrapped.length * 3.5 + 3.5;
    } else {
      y += 2.5;
    }
  });

  // PAGE 4+: FULL ANSWERS
  doc.addPage();
  y = 20;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.setTextColor(26, 26, 26);
  doc.text(`Full Questionnaire Answers · ${title}`, left, y);
  y += 8;

  const ans = submission.answers;
  const legacyQuestionnaire = isLegacyQuestionnaire(ans);
  const phaseTwoQuestionnaire = isPhaseTwoQuestionnaire(ans);
  const threeWords = (ans.q5_threeWords || []).filter(Boolean).join(", ");
  const groupedPeople = getRoleAwareQ10People(ans);
  const formatPdfSideText = (
    label: string,
    sideData: typeof groupedPeople.bride
  ): string | null => {
    const parts: string[] = [];
    if (sideData.photos.length > 0) {
      const caps = sideData.photos
        .map((ph) => ph.caption?.trim())
        .filter((c): c is string => Boolean(c));
      parts.push(
        `${sideData.photos.length} ${sideData.photos.length === 1 ? "photo" : "photos"}${
          caps.length > 0 ? ` (${caps.join(", ")})` : ""
        }`
      );
    }
    if (sideData.members.length > 0) {
      parts.push(
        sideData.members
          .map((m) => `${m.name} (${m.relationship})${m.mustCapture ? " [Must capture]" : ""}`)
          .join(", ")
      );
    }
    if (sideData.notes.trim()) {
      parts.push(`Notes: ${sideData.notes.trim()}`);
    }
    return parts.length > 0 ? `${label}: ${parts.join(" | ")}` : null;
  };
  const q10AnswerLines = [
    formatPdfSideText(`${groupedPeople.brideRoleLabel}'s Side`, groupedPeople.bride),
    formatPdfSideText(`${groupedPeople.groomRoleLabel}'s Side`, groupedPeople.groom),
    groupedPeople.sharedMembers.length > 0
      ? `Both Sides: ${groupedPeople.sharedMembers
          .map((m) => `${m.name} (${m.relationship})`)
          .join(", ")}`
      : null,
    groupedPeople.legacyTreeNotes ? `Notes: ${groupedPeople.legacyTreeNotes}` : null,
  ].filter((x): x is string => Boolean(x));
  const filmFeelStr = Array.isArray((ans.q11_filmFeel as any)?.selected)
    ? [
        ...((ans.q11_filmFeel as any).selected || []),
        (ans.q11_filmFeel as any).other ? `Other: ${(ans.q11_filmFeel as any).other}` : null,
      ].filter(Boolean).join(", ")
    : typeof ans.q11_filmFeel === "string"
    ? ans.q11_filmFeel
    : "N/A";
  const toneStr = Array.isArray((ans.q13_tone as any)?.selected)
    ? [
        ...((ans.q13_tone as any).selected || []),
        (ans.q13_tone as any).other ? `Other: ${(ans.q13_tone as any).other}` : null,
      ].filter(Boolean).join(", ")
    : typeof ans.q13_tone === "string"
    ? ans.q13_tone
    : "N/A";

  const groupedWardrobe = getRoleAwareWardrobe(ans);
  const formatWardrobePdfSideText = (
    heading: string,
    side: typeof groupedWardrobe.bride
  ): string | null => {
    const parts: string[] = [];
    if (side.notes.trim()) parts.push(`Notes: ${side.notes.trim()}`);
    if (side.links.length > 0) parts.push(`Links: ${side.links.join(", ")}`);
    if (phaseTwoQuestionnaire && side.videoLinks?.length) {
      parts.push(`Video links: ${side.videoLinks.join(", ")}`);
    }
    if (side.photos.length > 0) parts.push(`Photos: ${side.photos.length}`);
    return parts.length > 0 ? `${heading}:\n${parts.join("\n")}` : null;
  };
  const wardrobeBaseText = groupedWardrobe.legacyShared
    ? `Notes: ${groupedWardrobe.legacyShared.notes || "None"}\nLinks: ${groupedWardrobe.legacyShared.links.join(", ") || "None"}`
    : [
        formatWardrobePdfSideText(`${groupedWardrobe.brideRoleLabel}'s wardrobe`, groupedWardrobe.bride) || `${groupedWardrobe.brideRoleLabel}'s wardrobe: None`,
        formatWardrobePdfSideText(`${groupedWardrobe.groomRoleLabel}'s wardrobe`, groupedWardrobe.groom) || `${groupedWardrobe.groomRoleLabel}'s wardrobe: None`,
      ].join("\n\n");
  const wardrobeEventText = phaseTwoQuestionnaire
    ? (ans.wardrobeEvents || [])
        .map((event) => {
          const partnerDetails = [
            [p1, event.partnerA],
            [p2, event.partnerB],
          ] as const;
          const lines = partnerDetails.flatMap(([name, details]) => {
            const values = [
              details?.designerName ? `Designer: ${details.designerName}` : "",
              details?.designerInstagramUrl ? `Designer Instagram: ${details.designerInstagramUrl}` : "",
              details?.storeName ? `Store: ${details.storeName}` : "",
              details?.storeInstagramUrl ? `Store Instagram: ${details.storeInstagramUrl}` : "",
            ].filter(Boolean);
            return values.length ? [`${name}: ${values.join(" · ")}`] : [];
          });
          return lines.length ? `${event.name}:\n${lines.join("\n")}` : "";
        })
        .filter(Boolean)
        .join("\n\n")
    : "";
  const q13PdfAnswerText = [wardrobeBaseText, wardrobeEventText]
    .filter(Boolean)
    .join("\n\n");

  const groupedDecor = getGroupedDecorEvents(ans);
  const q14PdfAnswerText =
    groupedDecor.populatedEvents.length > 0
      ? groupedDecor.populatedEvents
          .map((ev) => {
            const parts: string[] = [];
            if (ev.links.length > 0) parts.push(`Links: ${ev.links.join(", ")}`);
            if (phaseTwoQuestionnaire && ev.videoLinks?.length) {
              parts.push(`Video links: ${ev.videoLinks.join(", ")}`);
            }
            if (ev.notes.trim()) parts.push(`Notes: ${ev.notes.trim()}`);
            if (ev.images.length > 0) parts.push(`Images: ${ev.images.length}`);
            return `${ev.name}:\n${parts.join("\n")}`;
          })
          .join("\n\n")
      : "Not answered";

  const fullQuestions = [
    ...(legacyQuestionnaire
      ? [{
          q: questionHeading(ans, 1, "What do you call each other?"),
          a: `${p1} calls ${p2}: "${ans.q1_calls?.aCallsB || ""}" · ${p2} calls ${p1}: "${ans.q1_calls?.bCallsA || ""}"${ans.couplePhotoUrl ? "\nCouple photo attached: Yes" : ""}`,
        }]
      : [{
          q: questionHeading(ans, 1, "Couple photo"),
          a: [
            ans.couplePhotoUrl ? "Couple photo attached: Yes" : "No couple photo provided",
            ...(phaseTwoQuestionnaire && ans.coupleAddress?.trim() ? [`Couple address: ${ans.coupleAddress}`] : []),
            ...(phaseTwoQuestionnaire && ans.partnerInstagrams?.partnerA?.trim() ? [`${p1}'s Instagram: ${ans.partnerInstagrams.partnerA}`] : []),
            ...(phaseTwoQuestionnaire && ans.partnerInstagrams?.partnerB?.trim() ? [`${p2}'s Instagram: ${ans.partnerInstagrams.partnerB}`] : []),
          ].join("\n"),
        }]),
    ...(phaseTwoQuestionnaire ? [{
      q: questionHeading(ans, 26, "Last but not least, we'd love to hear your story. How did your journey begin, and what would you love us to know about the two of you?"),
      a: ans.loveStoryNarrative || "Not answered",
    }] : []),
    { q: questionHeading(ans, 2, "What do you do for living & passions?"), a: `${p1}: ${ans.q2_workPassion?.partnerA || "N/A"}\n${p2}: ${ans.q2_workPassion?.partnerB || "N/A"}` },
    ...(legacyQuestionnaire ? [
      { q: questionHeading(ans, 3, "How did you first meet?"), a: ans.q3_firstMeet || "Not answered" },
      { q: questionHeading(ans, 4, "First impression of each other?"), a: `${p1}: ${ans.q4_firstImpression?.partnerA || "N/A"}\n${p2}: ${ans.q4_firstImpression?.partnerB || "N/A"}` },
    ] : []),
    { q: questionHeading(ans, 5, "Couple in three words?"), a: threeWords || "Not answered" },
    ...(legacyQuestionnaire ? [
      { q: questionHeading(ans, 6, "What do you enjoy doing together?"), a: `${(ans.q6_activities?.selected || []).join(", ")} ${ans.q6_activities?.other || ""}` },
      { q: questionHeading(ans, 7, "What do you love most about each other?"), a: `${p1}: ${ans.q7_loveMost?.partnerA || "N/A"}\n${p2}: ${ans.q7_loveMost?.partnerB || "N/A"}` },
      { q: questionHeading(ans, 8, "Funny story / inside joke?"), a: ans.q8_funnyStory || "Not answered" },
    ] : []),
    { q: questionHeading(ans, 9, "How did the proposal happen?"), a: ans.q9_proposal?.story || "Not answered" },
    { q: questionHeading(ans, 10, `Family members & tree (${groupedPeople.brideRoleLabel} & ${groupedPeople.groomRoleLabel} sides)`), a: q10AnswerLines.join("\n") || "None" },
    { q: questionHeading(ans, 11, "Film & photo feel?"), a: formatSplitTextForExport(ans, "q11_filmFeel", filmFeelStr || "Not answered") },
    ...(phaseTwoQuestionnaire ? [{
      q: questionHeading(ans, 31, "Song preferences for your wedding film"),
      a: ans.filmSongPreferences?.trim() || "Not answered",
    }] : []),
    ...((ans.q12_references?.links?.length || ans.q12_references?.images?.length || (phaseTwoQuestionnaire && ans.q12_references?.videoLinks?.length) || (legacyQuestionnaire && ans.q12_references?.notes?.trim()))
      ? [{
          q: questionHeading(ans, 12, "References & Links"),
          a: [
            `Links: ${(ans.q12_references?.links || []).join(", ") || "None"}`,
            phaseTwoQuestionnaire && ans.q12_references?.videoLinks?.length
              ? `Video links: ${ans.q12_references.videoLinks.join(", ")}`
              : "",
            ans.q12_references?.images?.length ? `Reference images: ${ans.q12_references.images.length}` : "",
            legacyQuestionnaire ? `Notes: ${ans.q12_references?.notes || "None"}` : "",
          ].filter(Boolean).join("\n"),
        }]
      : []),
    { q: questionHeading(ans, 13, "Have you finalised your wedding wardrobe? Share your outfit plans, colour preferences, and styling ideas. Knowing these details helps us plan your photography and films more thoughtfully."), a: q13PdfAnswerText },
    { q: questionHeading(ans, 14, "Wedding Decor Mood Board & References"), a: q14PdfAnswerText },
    { q: questionHeading(ans, 15, "Wedding day tone?"), a: formatSplitTextForExport(ans, "q13_tone", toneStr || "Not answered") },
    { q: questionHeading(ans, 16, "Moments looking forward to?"), a: formatSplitTextForExport(ans, "q14_moments", `${(ans.q14_moments?.selected || []).join(", ")} ${ans.q14_moments?.other || ""}`) },
    {
      q: questionHeading(ans, 17, phaseTwoQuestionnaire ? "Is there anything you definitely want us to avoid shooting?" : "Definitely capture / avoid?"),
      a: phaseTwoQuestionnaire
        ? formatSplitTextForExport(ans, "q15_avoidShooting", ans.q15_avoidShooting || "Not answered")
        : formatSplitTextForExport(ans, "q15_captureAvoid", `Capture: ${ans.q15_captureAvoid?.definitelyCapture || "N/A"}\nAvoid: ${ans.q15_captureAvoid?.pleaseAvoid || "N/A"}`),
    },
    { q: questionHeading(ans, 18, "Non-negotiables?"), a: formatSplitTextForExport(ans, "q16_nonNegotiables", ans.q16_nonNegotiables || "Not answered") },
    { q: questionHeading(ans, 19, "Who will be more emotional?"), a: formatSplitTextForExport(ans, "q17_emotional", ans.q17_emotional || "Not answered") },
    { q: questionHeading(ans, 20, "Camera versatility?"), a: formatSplitTextForExport(ans, "q18_cameraVersatility", ans.q18_cameraVersatility || "Not answered") },
    { q: questionHeading(ans, 21, "What mattered most when choosing OAKS Wedding?"), a: formatSplitTextForExport(ans, "choosingOaks", ans.choosingOaks || "Not answered") },
    { q: questionHeading(ans, 22, "Guidance comfort?"), a: formatSplitTextForExport(ans, "q20_guidanceComfort", ans.q20_guidanceComfort || "Not answered") },
    { q: questionHeading(ans, 23, "Comfort tips?"), a: formatSplitTextForExport(ans, "q21_comfortTips", `${(ans.q21_comfortTips?.selected || []).join(", ")} ${ans.q21_comfortTips?.notes || ""}`) },
    { q: questionHeading(ans, 24, "Future film feeling?"), a: formatSplitTextForExport(ans, "q22_futureFeeling", ans.q22_futureFeeling || "Not answered") },
    {
      q: questionHeading(ans, 25, "Primary point of contact?"),
      a: ans.primaryContact?.role
        ? [
            `Role: ${ans.primaryContact.role}`,
            ans.primaryContact.role === "Someone else" && ans.primaryContact.side ? `Side: ${ans.primaryContact.side}` : null,
            ans.primaryContact.role === "Someone else" && (ans.primaryContact.designation || ans.primaryContact.gender)
              ? `Role designation: ${ans.primaryContact.designation || ans.primaryContact.gender}`
              : null,
            `Name: ${ans.primaryContact.name || "N/A"}`,
            `Phone / WhatsApp: ${ans.primaryContact.phone || "N/A"}`,
          ]
            .filter(Boolean)
            .join("\n")
        : "Not answered",
    },
    ...(!phaseTwoQuestionnaire ? [{ q: questionHeading(ans, 26, "Your story & journey?"), a: ans.loveStoryNarrative || "Not answered" }] : []),
    { q: questionHeading(ans, 27, "Is there anything else you'd like to let us know?"), a: formatSplitTextForExport(ans, "q23_oneLastThing", `${ans.q23_oneLastThing?.notes || "Not answered"}`) },
    ...(phaseTwoQuestionnaire ? [{
      q: questionHeading(ans, 30, "Vendor form"),
      a: ([
        ["weddingDecorator", "Wedding decorator"],
        ["weddingPlanner", "Wedding planner"],
        ["makeupArtist", "Makeup artist"],
        ["dj", "DJ"],
        ["florist", "Florist"],
        ["draper", "Draper"],
        ["hairStylist", "Hair stylist"],
        ["socialMediaTeam", "Social media team"],
        ["caterers", "Caterers"],
        ["band", "Band"],
      ] as const).map(([key, label]) => {
        const vendor = ans.vendorForm?.[key];
        const details = vendor?.notApplicable
          ? "Not hired yet / Not applicable"
          : [vendor?.businessName, vendor?.contactNumber, vendor?.instagramUrl].filter(Boolean).join(" · ") || "Not provided";
        return `${label}: ${details}`;
      }).join("\n"),
    }] : []),
  ];

  for (const item of fullQuestions) {
    if (y > 260) {
      doc.addPage();
      y = 20;
    }

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(26, 26, 26);
    const wrappedQuestion = doc.splitTextToSize(item.q, contentWidth);
    doc.text(wrappedQuestion, left, y);
    y += wrappedQuestion.length * 4.5 + 1;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(60, 60, 60);
    const splitA = doc.splitTextToSize(item.a, contentWidth);
    doc.text(splitA, left, y);
    y += splitA.length * 4.2 + 3;

    // Embed Q1 Couple Photo
    if (item.q.startsWith("Q1.") && ans.couplePhotoUrl) {
      const couplePhotoData = await loadImageAsDataUrl(ans.couplePhotoUrl);
      if (couplePhotoData) {
        if (y > 220) {
          doc.addPage();
          y = 20;
        }
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.setTextColor(176, 141, 87);
        doc.text("Couple Photo Attached:", left, y);
        y += 4;
        try {
          doc.addImage(couplePhotoData, "JPEG", left, y, 42, 42);
          y += 46;
        } catch {
          // ignore
        }
      }
    }

    // Embed Q10 Images (Bride's Side & Groom's Side photos + legacy fallbacks)
    if (item.q.startsWith("Q10.")) {
      const renderPdfSidePhotos = async (
        sideHeading: string,
        photos: { url: string; label?: string }[]
      ) => {
        if (photos.length === 0) return;
        if (y > 222) {
          doc.addPage();
          y = 20;
        }
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.setTextColor(176, 141, 87);
        doc.text(`${sideHeading} (${photos.length}):`, left, y);
        y += 4;

        let mx = left;
        for (const pItem of photos.slice(0, 12)) {
          const mData = await loadImageAsDataUrl(pItem.url);
          if (mData) {
            if (mx + 32 > left + contentWidth) {
              mx = left;
              y += 30;
              if (y > 250) {
                doc.addPage();
                y = 20;
              }
            }
            try {
              doc.addImage(mData, "JPEG", mx, y, 28, 21);
              if (pItem.label) {
                doc.setFont("helvetica", "normal");
                doc.setFontSize(6.5);
                doc.setTextColor(40, 40, 40);
                doc.text(pItem.label.slice(0, 18), mx, y + 24.5);
              }
              mx += 32;
            } catch {
              // ignore
            }
          }
        }
        y += 30;
      };

      await renderPdfSidePhotos(`${groupedPeople.brideRoleLabel}'s Side Family & VIP Photos`, [
        ...groupedPeople.bride.photos.map((ph, idx) => ({
          url: ph.url,
          label: ph.caption?.trim() || `Photo ${idx + 1}`,
        })),
        ...groupedPeople.bride.members
          .filter((m) => Boolean(m.photoUrl))
          .map((m) => ({ url: m.photoUrl!, label: m.name })),
      ]);

      await renderPdfSidePhotos(`${groupedPeople.groomRoleLabel}'s Side Family & VIP Photos`, [
        ...groupedPeople.groom.photos.map((ph, idx) => ({
          url: ph.url,
          label: ph.caption?.trim() || `Photo ${idx + 1}`,
        })),
        ...groupedPeople.groom.members
          .filter((m) => Boolean(m.photoUrl))
          .map((m) => ({ url: m.photoUrl!, label: m.name })),
      ]);

      // Legacy tree photo fallback
      if (groupedPeople.legacyTreePhotoUrl) {
        const treeData = await loadImageAsDataUrl(groupedPeople.legacyTreePhotoUrl);
        if (treeData) {
          if (y > 215) {
            doc.addPage();
            y = 20;
          }
          doc.setFont("helvetica", "bold");
          doc.setFontSize(8);
          doc.setTextColor(176, 141, 87);
          doc.text("Family Tree / Sketch Attached:", left, y);
          y += 4;
          try {
            doc.addImage(treeData, "JPEG", left, y, 75, 48);
            y += 52;
          } catch {
            // ignore
          }
        }
      }

      // Legacy shared member photos fallback
      const sharedWithPhotos = groupedPeople.sharedMembers.filter((m) =>
        Boolean(m.photoUrl)
      );
      if (sharedWithPhotos.length > 0) {
        await renderPdfSidePhotos(
          "Mutual / Shared VIP Photos",
          sharedWithPhotos.map((m) => ({ url: m.photoUrl!, label: m.name }))
        );
      }
    }

    // Embed Q12 Images (Reference Mood Photos)
    if (item.q.startsWith("Q12.")) {
      const refImages = ans.q12_references?.images || [];
      if (refImages.length > 0) {
        if (y > 225) {
          doc.addPage();
          y = 20;
        }
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.setTextColor(176, 141, 87);
        doc.text(`Reference Inspiration Photos (${refImages.length}):`, left, y);
        y += 4;

        let rx = left;
        for (const img of refImages.slice(0, 6)) {
          const rData = await loadImageAsDataUrl(img);
          if (rData) {
            if (rx + 42 > left + contentWidth) {
              rx = left;
              y += 32;
              if (y > 255) {
                doc.addPage();
                y = 20;
              }
            }
            try {
              doc.addImage(rData, "JPEG", rx, y, 38, 27);
              rx += 42;
            } catch {
              // ignore
            }
          }
        }
        y += 32;
      }
    }

    // Embed Q13 Images (Bride's wardrobe, Groom's wardrobe, and legacy fallback)
    if (item.q.startsWith("Q13.")) {
      const renderPdfWardrobePhotos = async (
        headingLabel: string,
        imagesList: string[]
      ) => {
        if (imagesList.length === 0) return;
        if (y > 225) {
          doc.addPage();
          y = 20;
        }
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.setTextColor(176, 141, 87);
        doc.text(`${headingLabel} (${imagesList.length}):`, left, y);
        y += 4;

        let ox = left;
        for (const img of imagesList.slice(0, 12)) {
          const oData = await loadImageAsDataUrl(img);
          if (oData) {
            if (ox + 42 > left + contentWidth) {
              ox = left;
              y += 32;
              if (y > 255) {
                doc.addPage();
                y = 20;
              }
            }
            try {
              doc.addImage(oData, "JPEG", ox, y, 38, 27);
              ox += 42;
            } catch {
              // ignore
            }
          }
        }
        y += 32;
      };

      if (groupedWardrobe.legacyShared) {
        await renderPdfWardrobePhotos(
          "Wedding Outfit Photos",
          groupedWardrobe.legacyShared.photos
        );
      } else {
        await renderPdfWardrobePhotos(
          `${groupedWardrobe.brideRoleLabel}'s wardrobe — Outfit Photos`,
          groupedWardrobe.bride.photos
        );
        await renderPdfWardrobePhotos(
          `${groupedWardrobe.groomRoleLabel}'s wardrobe — Outfit Photos`,
          groupedWardrobe.groom.photos
        );
      }
    }

    // Embed Q14 Images (Per-event Decor Mood Board Photos in couple's order)
    if (item.q.startsWith("Q14.")) {
      for (const ev of groupedDecor.populatedEvents) {
        if (ev.images.length === 0) continue;
        if (y > 225) {
          doc.addPage();
          y = 20;
        }
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.setTextColor(176, 141, 87);
        doc.text(`${ev.name} — Decor Mood Board Photos (${ev.images.length}):`, left, y);
        y += 4;

        let dx = left;
        for (const img of ev.images.slice(0, 12)) {
          const dData = await loadImageAsDataUrl(img);
          if (dData) {
            if (dx + 42 > left + contentWidth) {
              dx = left;
              y += 32;
              if (y > 255) {
                doc.addPage();
                y = 20;
              }
            }
            try {
              doc.addImage(dData, "JPEG", dx, y, 38, 27);
              dx += 42;
            } catch {
              // ignore
            }
          }
        }
        y += 32;
      }
    }

    // Embed Q27 Images (Attached Photos — includes both partners' images when split)
    if (item.q.startsWith("Q27.")) {
      const lastImages = getAllQ27ImagesForExport(ans);
      if (lastImages.length > 0) {
        if (y > 225) {
          doc.addPage();
          y = 20;
        }
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.setTextColor(176, 141, 87);
        doc.text(`Attached Photos (${lastImages.length}):`, left, y);
        y += 4;

        let lx = left;
        for (const img of lastImages.slice(0, 6)) {
          const lData = await loadImageAsDataUrl(img);
          if (lData) {
            if (lx + 42 > left + contentWidth) {
              lx = left;
              y += 32;
              if (y > 255) {
                doc.addPage();
                y = 20;
              }
            }
            try {
              doc.addImage(lData, "JPEG", lx, y, 38, 27);
              lx += 42;
            } catch {
              // ignore
            }
          }
        }
        y += 32;
      }
    }

    y += 3;
  }

  doc.save(filename);
}

/**
 * Export submission as Word (.docx) document
 */
export async function exportToDocx(rawSubmission: SubmissionRecord) {
  const submission = await ensureExportMediaResolved(rawSubmission);
  const p1 = submission.partner1 || "Partner 1";
  const p2 = submission.partner2 || "Partner 2";
  const ans = submission.answers;
  const legacyQuestionnaire = isLegacyQuestionnaire(ans);
  const phaseTwoQuestionnaire = isPhaseTwoQuestionnaire(ans);
  const docxDisplayId = submission.displayId || "OAKS";
  const filename = `${docxDisplayId}_${p1}_${p2}_OAKS_Brief.docx`.replace(/[^a-zA-Z0-9_-]/g, "_");

  const filmFeelDocxStr = Array.isArray((ans.q11_filmFeel as any)?.selected)
    ? [
        ...((ans.q11_filmFeel as any).selected || []),
        (ans.q11_filmFeel as any).other ? `Other: ${(ans.q11_filmFeel as any).other}` : null,
      ].filter(Boolean).join(", ")
    : typeof ans.q11_filmFeel === "string"
    ? ans.q11_filmFeel
    : "Not answered";

  const toneDocxStr = Array.isArray((ans.q13_tone as any)?.selected)
    ? [
        ...((ans.q13_tone as any).selected || []),
        (ans.q13_tone as any).other ? `Other: ${(ans.q13_tone as any).other}` : null,
      ].filter(Boolean).join(", ")
    : typeof ans.q13_tone === "string"
    ? ans.q13_tone
    : "Not answered";

  const isOutdatedCheatSheetDocx = Boolean(
    !submission.cheatSheet ||
      submission.cheatSheet.includes("Who will cry first:") ||
      submission.cheatSheet.includes("Camera Versatility:") ||
      submission.cheatSheet.includes("Quiet Notes & Surprises") ||
      !submission.cheatSheet.includes("01 — THE VIBE") ||
      !submission.cheatSheet.includes("02 — TOP PRIORITIES") ||
      (phaseTwoQuestionnaire &&
        !submission.cheatSheet.includes("07 — COUPLE CONTACTS & VENDORS"))
  );
  const docxCheatSheetText = isOutdatedCheatSheetDocx
    ? synthesizeCheatSheet(submission.answers)
    : submission.cheatSheet!;

  const isOutdatedInterviewV1Docx = Boolean(
    submission.interviewQuestions &&
      (submission.interviewQuestions.includes("rushing through your chest") ||
        submission.interviewQuestions.includes("eyes tell you that words never could") ||
        submission.interviewQuestions.includes("mean to your souls") ||
        submission.interviewQuestions.includes("paths first crossed ("))
  );
  const docxInterviewText = (!submission.interviewQuestions || isOutdatedInterviewV1Docx)
    ? synthesizeInterviewQuestions(submission.answers)
    : submission.interviewQuestions;

  const { Document, Packer, Paragraph, TextRun, HeadingLevel, ImageRun } = await import("docx");

  // Pre-load image bytes asynchronously for embedding
  const groupedDocxPeople = getRoleAwareQ10People(ans);
  const couplePhotoBytes = await loadImageAsUint8Array(ans.couplePhotoUrl);
  const treePhotoBytes = await loadImageAsUint8Array(groupedDocxPeople.legacyTreePhotoUrl);
  const brideSidePhotoBytes = await Promise.all(
    [
      ...groupedDocxPeople.bride.photos.map((ph, idx) => ({
        name: ph.caption?.trim() || `${groupedDocxPeople.brideRoleLabel}'s Side Photo ${idx + 1}`,
        url: ph.url,
      })),
      ...groupedDocxPeople.bride.members
        .filter((m) => Boolean(m.photoUrl))
        .map((m) => ({ name: m.name, url: m.photoUrl! })),
    ]
      .slice(0, 12)
      .map(async (item) => ({
        name: item.name,
        bytes: await loadImageAsUint8Array(item.url),
      }))
  );
  const groomSidePhotoBytes = await Promise.all(
    [
      ...groupedDocxPeople.groom.photos.map((ph, idx) => ({
        name: ph.caption?.trim() || `${groupedDocxPeople.groomRoleLabel}'s Side Photo ${idx + 1}`,
        url: ph.url,
      })),
      ...groupedDocxPeople.groom.members
        .filter((m) => Boolean(m.photoUrl))
        .map((m) => ({ name: m.name, url: m.photoUrl! })),
    ]
      .slice(0, 12)
      .map(async (item) => ({
        name: item.name,
        bytes: await loadImageAsUint8Array(item.url),
      }))
  );
  const sharedVipPhotoBytes = await Promise.all(
    groupedDocxPeople.sharedMembers
      .filter((m) => Boolean(m.photoUrl))
      .slice(0, 6)
      .map(async (m) => ({
        name: m.name,
        bytes: await loadImageAsUint8Array(m.photoUrl),
      }))
  );
  const refPhotoBytes = await Promise.all(
    (ans.q12_references?.images || [])
      .slice(0, 6)
      .map(async (img) => await loadImageAsUint8Array(img))
  );
  const groupedDocxWardrobe = getRoleAwareWardrobe(ans);
  const outfitPhotoBytes = await Promise.all(
    (groupedDocxWardrobe.legacyShared?.photos || [])
      .slice(0, 12)
      .map(async (img) => await loadImageAsUint8Array(img))
  );
  const brideOutfitPhotoBytes = await Promise.all(
    groupedDocxWardrobe.bride.photos
      .slice(0, 12)
      .map(async (img) => await loadImageAsUint8Array(img))
  );
  const groomOutfitPhotoBytes = await Promise.all(
    groupedDocxWardrobe.groom.photos
      .slice(0, 12)
      .map(async (img) => await loadImageAsUint8Array(img))
  );
  const groupedDocxDecor = getGroupedDecorEvents(ans);
  const decorEventDocxEntries = await Promise.all(
    groupedDocxDecor.populatedEvents.map(async (ev) => ({
      event: ev,
      photoBytes: await Promise.all(
        ev.images
          .slice(0, 12)
          .map(async (img) => await loadImageAsUint8Array(img))
      ),
    }))
  );
  const lastPhotoBytes = await Promise.all(
    getAllQ27ImagesForExport(ans)
      .slice(0, 12)
      .map(async (img) => await loadImageAsUint8Array(img))
  );

  const doc = new Document({
    sections: [
      {
        properties: {},
        children: [
          // Header
          new Paragraph({
            text: `${STUDIO_NAME.toUpperCase()} · SHOOT DAY CHEAT SHEET`,
            heading: HeadingLevel.HEADING_2,
          }),
          new Paragraph({
            children: [
              new TextRun({ text: `${p1} & ${p2} (${submission.displayId || "Unnumbered"})`, bold: true, size: 36 }),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun({ text: `Wedding Date: ${submission.weddingDate || "TBD"}`, bold: true }),
              new TextRun({ text: `  |  Phone: ${submission.phone || "N/A"}` }),
              new TextRun({ text: `  |  Email: ${submission.email || "N/A"}` }),
            ],
          }),
          new Paragraph({ text: "" }),

          // Shoot Day Cheat Sheet Section (01–06 + Technical)
          new Paragraph({
            text: "SHOOT DAY PRODUCTION CHEAT SHEET",
            heading: HeadingLevel.HEADING_2,
          }),
          new Paragraph({
            children: [
              new TextRun({
                text: `Quick-reference production cue sheet for ${p1} & ${p2} (30–60s scan · ~150–220 words)`,
                italics: true,
                color: "666666",
              }),
            ],
          }),
          new Paragraph({ text: "" }),
          ...docxCheatSheetText
            .split("\n")
            .filter((l) => {
              const t = l.trim();
              return (
                !t.startsWith("OAKS WEDDING") &&
                t !== `${p1.toUpperCase()} & ${p2.toUpperCase()}` &&
                t !== "WEDDING DAY CHEAT SHEET"
              );
            })
            .map((line) => {
              const trimmed = line.trim();
              if (!trimmed) return new Paragraph({ text: "" });
              const isSectionHeading =
                /^\d{2}\s*—/.test(trimmed) || trimmed === "TECHNICAL NON-NEGOTIABLE";
              if (isSectionHeading) {
                return new Paragraph({
                  text: trimmed,
                  heading: HeadingLevel.HEADING_3,
                });
              }
              if (trimmed.startsWith("*") || trimmed.startsWith("-")) {
                return new Paragraph({
                  bullet: { level: 0 },
                  children: [
                    new TextRun({
                      text: trimmed.replace(/^[*•\-]\s*/, ""),
                    }),
                  ],
                });
              }
              return new Paragraph({
                children: [new TextRun({ text: trimmed })],
              });
            }),

          new Paragraph({ text: "" }),

          // The Couple Letter Section
          new Paragraph({
            text: "THE COUPLE LETTER — OUR UNDERSTANDING OF YOUR WEDDING",
            heading: HeadingLevel.HEADING_2,
          }),
          new Paragraph({
            children: [
              new TextRun({
                text: `Personalized client-facing letter for ${p1} & ${p2} (~400–600 words)`,
                italics: true,
                color: "666666",
              }),
            ],
          }),
          new Paragraph({ text: "" }),
          ...upgradeCoupleLetterIfNeeded(
            submission.coupleLetter,
            submission.answers
          ).letter
            .split("\n")
            .filter((l) => {
              const t = l.trim();
              return (
                !t.startsWith("THE COUPLE LETTER") &&
                !t.startsWith("---") &&
                !t.includes("====") &&
                t !== "Our Understanding of Your Wedding" &&
                t !== `${p1.toUpperCase()} & ${p2.toUpperCase()}`
              );
            })
            .map((line) => {
              const t = line.trim();
              if (!t) return new Paragraph({ text: "" });
              const isSectionHeading = /^\d{2}\s*—/.test(t) || t.startsWith("### ");
              if (isSectionHeading) {
                return new Paragraph({
                  text: t.replace(/^###\s+/, ""),
                  heading: HeadingLevel.HEADING_3,
                });
              }
              return new Paragraph({
                children: [new TextRun({ text: t })],
              });
            }),

          new Paragraph({ text: "" }),

          // Editorial Creative Brief Section
          new Paragraph({
            text: "EDITORIAL CREATIVE BRIEF",
            heading: HeadingLevel.HEADING_2,
          }),
          new Paragraph({
            children: [
              new TextRun({
                text: `All ${getVisibleQuestionCount(submission.answers)} questionnaire answers summarised for ${p1} & ${p2} across ${isPhaseTwoQuestionnaire(submission.answers) ? 7 : 6} chapters`,
                italics: true,
                color: "666666",
              }),
            ],
          }),
          new Paragraph({ text: "" }),
          ...(isOutdatedEditorialBrief(submission.editorialBrief, submission.answers)
            ? synthesizeEditorialBrief(submission.answers)
            : (submission.editorialBrief as string))
            .split("\n")
            .filter((l) => {
              const t = l.trim();
              return (
                !t.startsWith("OAKS WEDDING") &&
                !t.startsWith("---") &&
                !t.includes("====") &&
                !t.startsWith("EDITORIAL CREATIVE BRIEF") &&
                t !== "THE COUPLE STORY & WEDDING BRIEF" &&
                t !== `${p1.toUpperCase()} & ${p2.toUpperCase()}`
              );
            })
            .map((line) => {
              const t = line.trim();
              if (!t) return new Paragraph({ text: "" });
              const isChapterHeading =
                /^CHAPTER\s+\d+/i.test(t) ||
                /^\d{2}\s*—/.test(t) ||
                t === "THE FINAL THOUGHT" ||
                t.startsWith("### ");
              if (isChapterHeading) {
                return new Paragraph({
                  text: t.replace(/^###\s+/, ""),
                  heading: HeadingLevel.HEADING_3,
                });
              }
              const isQuestionHeading = /^Q\d{2}\.\s+/.test(t);
              if (isQuestionHeading) {
                return new Paragraph({
                  children: [new TextRun({ text: t, bold: true })],
                });
              }
              return new Paragraph({
                children: [new TextRun({ text: t })],
              });
            }),

          new Paragraph({ text: "" }),

          // 11 Testimonial & Interview Questions Section
          new Paragraph({
            text: "11 PERSONALIZED COUPLE INTERVIEW & TESTIMONIAL QUESTIONS",
            heading: HeadingLevel.HEADING_2,
          }),
          new Paragraph({
            children: [
              new TextRun({
                text: `On-day documentary interview cue sheet for ${p1} & ${p2}`,
                italics: true,
                color: "666666",
              }),
            ],
          }),
          new Paragraph({ text: "" }),
          ...parseInterviewDocument(
            docxInterviewText,
            p1,
            p2
          ).questions.flatMap((q) => [
            new Paragraph({
              children: [
                new TextRun({
                  text: `Q${String(q.number).padStart(2, "0")} — ${q.title} [Ask: ${q.askTarget}]`,
                  bold: true,
                  color: "B08D57",
                }),
              ],
            }),
            new Paragraph({
              children: [new TextRun({ text: `"${q.question}"` })],
            }),
            q.followUp
              ? new Paragraph({
                  children: [
                    new TextRun({
                      text: `Follow-up cue: "${q.followUp}"`,
                      italics: true,
                      color: "777777",
                    }),
                  ],
                })
              : new Paragraph({ text: "" }),
            new Paragraph({ text: "" }),
          ]),

          new Paragraph({ text: "" }),
          new Paragraph({
            text: "FULL QUESTIONNAIRE RESPONSES",
            heading: HeadingLevel.HEADING_2,
          }),

          // Q1
          ...(legacyQuestionnaire
            ? [
                new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 1)}. What do you call each other?`, bold: true })] }),
                new Paragraph({ text: `${p1} calls ${p2}: "${ans.q1_calls?.aCallsB || ""}" · ${p2} calls ${p1}: "${ans.q1_calls?.bCallsA || ""}"` }),
              ]
            : [
                new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 1)}. Couple photo`, bold: true })] }),
                new Paragraph({ text: couplePhotoBytes ? "Couple photo attached" : "No couple photo provided" }),
                ...(phaseTwoQuestionnaire
                  ? [
                      ...(ans.coupleAddress?.trim() ? [new Paragraph({ text: `Couple address: ${ans.coupleAddress}` })] : []),
                      ...(ans.partnerInstagrams?.partnerA?.trim() ? [new Paragraph({ text: `${p1}'s Instagram: ${ans.partnerInstagrams.partnerA}` })] : []),
                      ...(ans.partnerInstagrams?.partnerB?.trim() ? [new Paragraph({ text: `${p2}'s Instagram: ${ans.partnerInstagrams.partnerB}` })] : []),
                    ]
                  : []),
              ]),
          ...(couplePhotoBytes
            ? [
                new Paragraph({
                  children: [new TextRun({ text: "Couple Photo Attached:", bold: true, italics: true })],
                }),
                new Paragraph({
                  children: [
                    new ImageRun({
                      data: couplePhotoBytes,
                      transformation: { width: 160, height: 160 },
                      type: "jpg",
                    }),
                  ],
                }),
              ]
            : []),
          new Paragraph({ text: "" }),

          ...(phaseTwoQuestionnaire
            ? [
                new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 26)}. Last but not least, we'd love to hear your story. How did your journey begin, and what would you love us to know about the two of you?`, bold: true })] }),
                new Paragraph({ text: ans.loveStoryNarrative || "Not answered" }),
                new Paragraph({ text: "" }),
              ]
            : []),

          // Q2
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 2)}. Work & Passions`, bold: true })] }),
          new Paragraph({ text: `${p1}: ${ans.q2_workPassion?.partnerA || "N/A"} | ${p2}: ${ans.q2_workPassion?.partnerB || "N/A"}` }),
          new Paragraph({ text: "" }),

          // Q3
          ...(legacyQuestionnaire
            ? [
                new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 3)}. How did you first meet?`, bold: true })] }),
                new Paragraph({ text: ans.q3_firstMeet || "Not answered" }),
                new Paragraph({ text: "" }),
              ]
            : []),

          // Q4
          ...(legacyQuestionnaire
            ? [
                new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 4)}. First impressions`, bold: true })] }),
                new Paragraph({ text: `${p1}: ${ans.q4_firstImpression?.partnerA || "N/A"} | ${p2}: ${ans.q4_firstImpression?.partnerB || "N/A"}` }),
                new Paragraph({ text: "" }),
              ]
            : []),

          // Q5
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 5)}. Three words`, bold: true })] }),
          new Paragraph({ text: (ans.q5_threeWords || []).filter(Boolean).join(", ") || "Not answered" }),
          new Paragraph({ text: "" }),

          // Q6
          ...(legacyQuestionnaire
            ? [
                new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 6)}. Activities together`, bold: true })] }),
                new Paragraph({ text: `${(ans.q6_activities?.selected || []).join(", ")} ${ans.q6_activities?.other || ""}` }),
                new Paragraph({ text: "" }),
              ]
            : []),

          // Q7
          ...(legacyQuestionnaire
            ? [
                new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 7)}. Love most about each other`, bold: true })] }),
                new Paragraph({ text: `${p1}: ${ans.q7_loveMost?.partnerA || "N/A"} | ${p2}: ${ans.q7_loveMost?.partnerB || "N/A"}` }),
                new Paragraph({ text: "" }),
              ]
            : []),

          // Q8
          ...(legacyQuestionnaire
            ? [
                new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 8)}. Funny story / inside joke`, bold: true })] }),
                new Paragraph({ text: ans.q8_funnyStory || "Not answered" }),
                new Paragraph({ text: "" }),
              ]
            : []),

          // Q9
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 9)}. Proposal`, bold: true })] }),
          new Paragraph({ text: ans.q9_proposal?.story || "Not answered" }),
          new Paragraph({ text: "" }),

          // Q10
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 10)}. Family & People (${groupedDocxPeople.brideRoleLabel} & ${groupedDocxPeople.groomRoleLabel} Sides)`, bold: true })] }),
          new Paragraph({
            children: [new TextRun({ text: `${groupedDocxPeople.brideRoleLabel}'s Side:`, bold: true })],
          }),
          new Paragraph({
            text:
              [
                groupedDocxPeople.bride.photos.length > 0
                  ? `${groupedDocxPeople.bride.photos.length} photos uploaded`
                  : null,
                ...groupedDocxPeople.bride.members.map(
                  (m) => `${m.name} (${m.relationship})${m.mustCapture ? " [MUST CAPTURE]" : ""}`
                ),
                groupedDocxPeople.bride.notes.trim()
                  ? `Notes: ${groupedDocxPeople.bride.notes.trim()}`
                  : null,
              ]
                .filter(Boolean)
                .join(" | ") || "None",
          }),
          ...brideSidePhotoBytes
            .filter((vp) => vp.bytes !== null)
            .map(
              (vp) =>
                new Paragraph({
                  children: [
                    new TextRun({ text: `• ${vp.name}: `, bold: true }),
                    new ImageRun({
                      data: vp.bytes!,
                      transformation: { width: 120, height: 90 },
                      type: "jpg",
                    }),
                  ],
                })
            ),
          new Paragraph({
            children: [new TextRun({ text: `${groupedDocxPeople.groomRoleLabel}'s Side:`, bold: true })],
          }),
          new Paragraph({
            text:
              [
                groupedDocxPeople.groom.photos.length > 0
                  ? `${groupedDocxPeople.groom.photos.length} photos uploaded`
                  : null,
                ...groupedDocxPeople.groom.members.map(
                  (m) => `${m.name} (${m.relationship})${m.mustCapture ? " [MUST CAPTURE]" : ""}`
                ),
                groupedDocxPeople.groom.notes.trim()
                  ? `Notes: ${groupedDocxPeople.groom.notes.trim()}`
                  : null,
              ]
                .filter(Boolean)
                .join(" | ") || "None",
          }),
          ...groomSidePhotoBytes
            .filter((vp) => vp.bytes !== null)
            .map(
              (vp) =>
                new Paragraph({
                  children: [
                    new TextRun({ text: `• ${vp.name}: `, bold: true }),
                    new ImageRun({
                      data: vp.bytes!,
                      transformation: { width: 120, height: 90 },
                      type: "jpg",
                    }),
                  ],
                })
            ),
          ...(groupedDocxPeople.sharedMembers.length > 0
            ? [
                new Paragraph({
                  text: `Mutual / Both: ${groupedDocxPeople.sharedMembers
                    .map((m) => `${m.name} (${m.relationship})${m.mustCapture ? " [MUST CAPTURE]" : ""}`)
                    .join("; ")}`,
                }),
              ]
            : []),
          ...(groupedDocxPeople.legacyTreeNotes
            ? [new Paragraph({ text: `Notes: ${groupedDocxPeople.legacyTreeNotes}` })]
            : []),
          ...(treePhotoBytes
            ? [
                new Paragraph({
                  children: [new TextRun({ text: "Family Tree / Sketch Attached:", bold: true, italics: true })],
                }),
                new Paragraph({
                  children: [
                    new ImageRun({
                      data: treePhotoBytes,
                      transformation: { width: 340, height: 210 },
                      type: "jpg",
                    }),
                  ],
                }),
              ]
            : []),
          ...sharedVipPhotoBytes
            .filter((vp) => vp.bytes !== null)
            .map(
              (vp) =>
                new Paragraph({
                  children: [
                    new TextRun({ text: `• ${vp.name}: `, bold: true }),
                    new ImageRun({
                      data: vp.bytes!,
                      transformation: { width: 75, height: 75 },
                      type: "jpg",
                    }),
                  ],
                })
            ),
          new Paragraph({ text: "" }),

          // Q11
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 11)}. Film & Photo feel`, bold: true })] }),
          new Paragraph({ text: formatSplitTextForExport(ans, "q11_filmFeel", filmFeelDocxStr, " | ") }),
          new Paragraph({ text: "" }),

          ...(phaseTwoQuestionnaire
            ? [
                new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 31)}. Song preferences for your wedding film`, bold: true })] }),
                new Paragraph({ text: ans.filmSongPreferences?.trim() || "Not answered" }),
                new Paragraph({ text: "" }),
              ]
            : []),

          // Q12
          ...((ans.q12_references?.links?.length ||
            (phaseTwoQuestionnaire && ans.q12_references?.videoLinks?.length) ||
            ans.q12_references?.images?.length ||
            (legacyQuestionnaire && ans.q12_references?.notes?.trim()))
            ? [
                new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 12)}. References & Links`, bold: true })] }),
                new Paragraph({
                  text: [
                    (ans.q12_references?.links || []).length
                      ? `Links: ${ans.q12_references!.links!.join(", ")}`
                      : "",
                    phaseTwoQuestionnaire && ans.q12_references?.videoLinks?.length
                      ? `Video links: ${ans.q12_references.videoLinks.join(", ")}`
                      : "",
                    legacyQuestionnaire
                      ? `Notes: ${ans.q12_references?.notes || "None"}`
                      : "",
                  ].filter(Boolean).join(" | "),
                }),
                ...refPhotoBytes
                  .filter((b): b is Uint8Array => b !== null)
                  .map(
                    (b) =>
                      new Paragraph({
                        children: [
                          new ImageRun({
                            data: b,
                            transformation: { width: 180, height: 130 },
                            type: "jpg",
                          }),
                        ],
                      })
                  ),
                new Paragraph({ text: "" }),
              ]
            : []),

          // Q13
          new Paragraph({
            children: [
              new TextRun({
                text: `${questionNumber(ans, 13)}. Have you finalised your wedding wardrobe? Share your outfit plans, colour preferences, and styling ideas. Knowing these details helps us plan your photography and films more thoughtfully.`,
                bold: true,
              }),
            ],
          }),
          ...(groupedDocxWardrobe.legacyShared
            ? [
                new Paragraph({
                  text: `Notes: ${groupedDocxWardrobe.legacyShared.notes || "None"} | Links: ${
                    groupedDocxWardrobe.legacyShared.links.join(", ") || "None"
                  }${phaseTwoQuestionnaire && groupedDocxWardrobe.legacyShared.videoLinks?.length ? ` | Video links: ${groupedDocxWardrobe.legacyShared.videoLinks.join(", ")}` : ""}`,
                }),
                ...outfitPhotoBytes
                  .filter((b): b is Uint8Array => b !== null)
                  .map(
                    (b) =>
                      new Paragraph({
                        children: [
                          new ImageRun({
                            data: b,
                            transformation: { width: 180, height: 130 },
                            type: "jpg",
                          }),
                        ],
                      })
                  ),
              ]
            : [
                new Paragraph({
                  children: [new TextRun({ text: `${groupedDocxWardrobe.brideRoleLabel}'s wardrobe`, bold: true })],
                }),
                new Paragraph({
                  text: `Notes: ${groupedDocxWardrobe.bride.notes || "None"} | Links: ${
                    groupedDocxWardrobe.bride.links.join(", ") || "None"
                  }${phaseTwoQuestionnaire && groupedDocxWardrobe.bride.videoLinks?.length ? ` | Video links: ${groupedDocxWardrobe.bride.videoLinks.join(", ")}` : ""}`,
                }),
                ...brideOutfitPhotoBytes
                  .filter((b): b is Uint8Array => b !== null)
                  .map(
                    (b) =>
                      new Paragraph({
                        children: [
                          new ImageRun({
                            data: b,
                            transformation: { width: 180, height: 130 },
                            type: "jpg",
                          }),
                        ],
                      })
                  ),
                new Paragraph({
                  children: [new TextRun({ text: `${groupedDocxWardrobe.groomRoleLabel}'s wardrobe`, bold: true })],
                }),
                new Paragraph({
                  text: `Notes: ${groupedDocxWardrobe.groom.notes || "None"} | Links: ${
                    groupedDocxWardrobe.groom.links.join(", ") || "None"
                  }${phaseTwoQuestionnaire && groupedDocxWardrobe.groom.videoLinks?.length ? ` | Video links: ${groupedDocxWardrobe.groom.videoLinks.join(", ")}` : ""}`,
                }),
                ...groomOutfitPhotoBytes
                  .filter((b): b is Uint8Array => b !== null)
                  .map(
                    (b) =>
                      new Paragraph({
                        children: [
                          new ImageRun({
                            data: b,
                            transformation: { width: 180, height: 130 },
                            type: "jpg",
                          }),
                        ],
                      })
                  ),
              ]),
          ...(phaseTwoQuestionnaire
            ? (ans.wardrobeEvents || []).flatMap((event) => {
                const details = [
                  [p1, event.partnerA],
                  [p2, event.partnerB],
                ] as const;
                const rows = details.flatMap(([name, value]) => {
                  const parts = [
                    value?.designerName ? `Designer: ${value.designerName}` : "",
                    value?.designerInstagramUrl ? `Designer Instagram: ${value.designerInstagramUrl}` : "",
                    value?.storeName ? `Store: ${value.storeName}` : "",
                    value?.storeInstagramUrl ? `Store Instagram: ${value.storeInstagramUrl}` : "",
                  ].filter(Boolean);
                  return parts.length ? [`${name}: ${parts.join(" · ")}`] : [];
                });
                return rows.length
                  ? [new Paragraph({ children: [new TextRun({ text: event.name, bold: true })] }), new Paragraph({ text: rows.join("\n") })]
                  : [];
              })
            : []),
          new Paragraph({ text: "" }),

          // Q14
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 14)}. Wedding Decor Mood Board & References`, bold: true })] }),
          ...(decorEventDocxEntries.length === 0
            ? [new Paragraph({ text: "Not answered" })]
            : decorEventDocxEntries.flatMap(({ event: ev, photoBytes }) => [
                new Paragraph({
                  children: [new TextRun({ text: ev.name, bold: true })],
                }),
                new Paragraph({
                  text: `Links: ${ev.links.join(", ") || "None"}${phaseTwoQuestionnaire && ev.videoLinks?.length ? ` | Video links: ${ev.videoLinks.join(", ")}` : ""} | Notes: ${
                    ev.notes.trim() || "None"
                  }`,
                }),
                ...photoBytes
                  .filter((b): b is Uint8Array => b !== null)
                  .map(
                    (b) =>
                      new Paragraph({
                        children: [
                          new ImageRun({
                            data: b,
                            transformation: { width: 180, height: 130 },
                            type: "jpg",
                          }),
                        ],
                      })
                  ),
              ])),
          new Paragraph({ text: "" }),

          // Q15 (previously Q13)
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 15)}. Day Tone`, bold: true })] }),
          new Paragraph({ text: formatSplitTextForExport(ans, "q13_tone", toneDocxStr, " | ") }),
          new Paragraph({ text: "" }),

          // Q16 (previously Q14)
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 16)}. Key Moments`, bold: true })] }),
          new Paragraph({ text: formatSplitTextForExport(ans, "q14_moments", `${(ans.q14_moments?.selected || []).join(", ")} ${ans.q14_moments?.other || ""}`, " | ") }),
          new Paragraph({ text: "" }),

          // Q17 (previously Q15)
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 17)}. ${phaseTwoQuestionnaire ? "Is there anything you definitely want us to avoid shooting?" : "Capture vs Avoid"}`, bold: true })] }),
          new Paragraph({ text: phaseTwoQuestionnaire
            ? formatSplitTextForExport(ans, "q15_avoidShooting", ans.q15_avoidShooting || "Not answered", " | ")
            : formatSplitTextForExport(ans, "q15_captureAvoid", `Capture: ${ans.q15_captureAvoid?.definitelyCapture || "N/A"} | Avoid: ${ans.q15_captureAvoid?.pleaseAvoid || "N/A"}`, " | ") }),
          new Paragraph({ text: "" }),

          // Q18 (previously Q16)
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 18)}. Non-negotiables`, bold: true })] }),
          new Paragraph({ text: formatSplitTextForExport(ans, "q16_nonNegotiables", ans.q16_nonNegotiables || "Not answered", " | ") }),
          new Paragraph({ text: "" }),

          // Q19 (previously Q17)
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 19)}. Emotional`, bold: true })] }),
          new Paragraph({ text: formatSplitTextForExport(ans, "q17_emotional", ans.q17_emotional || "Not answered", " | ") }),
          new Paragraph({ text: "" }),

          // Q20 (previously Q18)
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 20)}. Camera Versatility`, bold: true })] }),
          new Paragraph({ text: formatSplitTextForExport(ans, "q18_cameraVersatility", ans.q18_cameraVersatility || "Not answered", " | ") }),
          new Paragraph({ text: "" }),

          // Q21 (previously Q19)
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 21)}. What mattered most when choosing OAKS Wedding`, bold: true })] }),
          new Paragraph({ text: formatSplitTextForExport(ans, "choosingOaks", ans.choosingOaks || "Not answered", " | ") }),
          new Paragraph({ text: "" }),

          // Q22
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 22)}. Guidance comfort`, bold: true })] }),
          new Paragraph({ text: formatSplitTextForExport(ans, "q20_guidanceComfort", ans.q20_guidanceComfort || "Not answered", " | ") }),
          new Paragraph({ text: "" }),

          // Q23
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 23)}. Comfort tips`, bold: true })] }),
          new Paragraph({ text: formatSplitTextForExport(ans, "q21_comfortTips", `${(ans.q21_comfortTips?.selected || []).join(", ")} ${ans.q21_comfortTips?.notes || ""}`, " | ") }),
          new Paragraph({ text: "" }),

          // Q24
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 24)}. Future film feeling`, bold: true })] }),
          new Paragraph({ text: formatSplitTextForExport(ans, "q22_futureFeeling", ans.q22_futureFeeling || "Not answered", " | ") }),
          new Paragraph({ text: "" }),

          // Q25: Primary Point of Contact
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 25)}. Primary point of contact`, bold: true })] }),
          new Paragraph({
            text: ans.primaryContact?.role
              ? [
                  `${ans.primaryContact.role}${
                    ans.primaryContact.role === "Someone else" &&
                    (ans.primaryContact.side || ans.primaryContact.designation || ans.primaryContact.gender)
                      ? ` (${[
                          ans.primaryContact.side,
                          ans.primaryContact.designation || ans.primaryContact.gender,
                        ]
                          .filter(Boolean)
                          .join(", ")})`
                      : ""
                  }`,
                  `Name: ${ans.primaryContact.name || "N/A"}`,
                  `Phone / WhatsApp: ${ans.primaryContact.phone || "N/A"}`,
                ].join(" | ")
              : "Not answered",
          }),
          new Paragraph({ text: "" }),

          // Q26
          ...(!phaseTwoQuestionnaire
            ? [
                new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 26)}. Your story & journey`, bold: true })] }),
                new Paragraph({ text: ans.loveStoryNarrative || "Not answered" }),
                new Paragraph({ text: "" }),
              ]
            : []),

          // Q27
          new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 27)}. Is there anything else you'd like to let us know?`, bold: true })] }),
          new Paragraph({ text: formatSplitTextForExport(ans, "q23_oneLastThing", ans.q23_oneLastThing?.notes || "Not answered", " | ") }),
          ...lastPhotoBytes
            .filter((b): b is Uint8Array => b !== null)
            .map(
              (b) =>
                new Paragraph({
                  children: [
                    new ImageRun({
                      data: b,
                      transformation: { width: 180, height: 130 },
                      type: "jpg",
                    }),
                  ],
                })
            ),
          ...(phaseTwoQuestionnaire
            ? [
                new Paragraph({ text: "" }),
                new Paragraph({ children: [new TextRun({ text: `${questionNumber(ans, 30)}. Vendor form`, bold: true })] }),
                ...([
                  ["weddingDecorator", "Wedding decorator"],
                  ["weddingPlanner", "Wedding planner"],
                  ["makeupArtist", "Makeup artist"],
                  ["dj", "DJ"],
                  ["florist", "Florist"],
                  ["draper", "Draper"],
                  ["hairStylist", "Hair stylist"],
                  ["socialMediaTeam", "Social media team"],
                  ["caterers", "Caterers"],
                  ["band", "Band"],
                ] as const).map(([key, label]) => {
                  const vendor = ans.vendorForm?.[key];
                  const details = vendor?.notApplicable
                    ? "Not hired yet / Not applicable"
                    : [vendor?.businessName, vendor?.contactNumber, vendor?.instagramUrl].filter(Boolean).join(" · ") || "Not provided";
                  return new Paragraph({ text: `${label}: ${details}` });
                }),
              ]
            : []),
        ],
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  downloadBlob(blob, filename);
}

/**
 * Export ONLY the Couple Letter as an elegant client-facing PDF document
 */
export async function exportCoupleLetterPdf(
  submission: SubmissionRecord,
  letterTextProp?: string,
  download: PdfDownloadHandler = downloadBlob
) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });

  const p1 = submission.partner1 || "Partner 1";
  const p2 = submission.partner2 || "Partner 2";
  const title = `${p1} & ${p2}`;
  const filename = safeDownloadFilename(
    `${submission.displayId || "OAKS"}_${p1}_${p2}_Couple_Letter`,
    "pdf"
  );

  const { letter: coupleLetterText } = upgradeCoupleLetterIfNeeded(
    letterTextProp || submission.coupleLetter,
    submission.answers
  );

  const left = 20;
  const contentWidth = 170;
  addDocumentHeader(
    doc,
    "The Couple Letter",
    "THE COUPLE LETTER",
    `Our Understanding of Your Wedding · ${title}`,
    submission.displayId,
    left,
    contentWidth,
    20
  );
  const flow = new PdfTextFlow(doc, "The Couple Letter", title, left, contentWidth, 51);

  for (const line of coupleLetterText.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      flow.y += 2.5;
      continue;
    }
    const isSectionHeading = /^\d{2}\s*—/.test(trimmed) || trimmed.startsWith("### ");
    if (isSectionHeading) {
      flow.heading(trimmed.replace(/^###\s+/, ""));
    } else if (
      trimmed.startsWith("THE COUPLE LETTER") ||
      trimmed.startsWith("---") ||
      trimmed.includes("====") ||
      trimmed.startsWith("Our Understanding of Your Wedding") ||
      trimmed === `${p1.toUpperCase()} & ${p2.toUpperCase()}`
    ) {
      // skip duplicate header text
    } else {
      flow.wrapped(trimmed, { fontSize: 9.5, lineHeight: 4.8, after: 3, color: [35, 35, 35] });
    }
  }

  addPdfFooters(doc, "The Couple Letter", left, contentWidth);
  savePdf(doc, filename, download);
}

/**
 * Export ONLY the Editorial Creative Brief as a fully paginated PDF.
 */
export async function exportEditorialBriefPdf(
  submission: SubmissionRecord,
  briefTextProp?: string,
  download: PdfDownloadHandler = downloadBlob
) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });
  const p1 = submission.partner1 || "Partner 1";
  const p2 = submission.partner2 || "Partner 2";
  const title = `${p1} & ${p2}`;
  const sourceText = briefTextProp || submission.editorialBrief || "";
  const briefText = isOutdatedEditorialBrief(sourceText, submission.answers)
    ? synthesizeEditorialBrief(submission.answers)
    : sourceText;
  const filename = safeDownloadFilename(
    `${submission.displayId || "OAKS"}_${p1}_${p2}_Editorial_Creative_Brief`,
    "pdf"
  );
  const left = 16;
  const contentWidth = 178;

  addDocumentHeader(
    doc,
    "Editorial Creative Brief",
    "THE COUPLE STORY & CREATIVE DIRECTION",
    `${title} · All ${getVisibleQuestionCount(submission.answers)} questionnaire answers summarized across ${isPhaseTwoQuestionnaire(submission.answers) ? 7 : 6} chapters`,
    submission.displayId,
    left,
    contentWidth,
    17
  );
  const flow = new PdfTextFlow(
    doc,
    "Editorial Creative Brief",
    title,
    left,
    contentWidth,
    51
  );

  for (const line of briefText.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      flow.y += 1.5;
      continue;
    }

    const isChapterHeading =
      /^CHAPTER\s+\d+/i.test(trimmed) ||
      /^\d{2}\s*—/.test(trimmed) ||
      trimmed === "THE FINAL THOUGHT" ||
      trimmed.startsWith("### ");
    const isQuestionHeading = /^Q\d{2}\.\s+/.test(trimmed);

    if (isChapterHeading) {
      flow.section(trimmed.replace(/^###\s+/, ""));
    } else if (isQuestionHeading) {
      flow.wrapped(trimmed, {
        fontStyle: "bold",
        fontSize: 9,
        lineHeight: 4.5,
        color: [26, 26, 26],
        after: 1,
      });
    } else if (
      trimmed.startsWith("OAKS WEDDING") ||
      trimmed.startsWith("---") ||
      trimmed.includes("====") ||
      trimmed.startsWith("EDITORIAL CREATIVE BRIEF") ||
      trimmed === "THE COUPLE STORY & WEDDING BRIEF" ||
      trimmed === `${p1.toUpperCase()} & ${p2.toUpperCase()}`
    ) {
      // The export header already carries the title and couple names.
    } else {
      const isNotProvided = trimmed === "- Not provided" || trimmed === "Not provided";
      flow.wrapped(trimmed, {
        fontStyle: isNotProvided ? "italic" : "normal",
        fontSize: 8.8,
        lineHeight: 4.3,
        color: isNotProvided ? [130, 125, 118] : [45, 45, 45],
        after: 1.5,
      });
    }
  }

  addPdfFooters(doc, "Editorial Creative Brief", left, contentWidth);
  savePdf(doc, filename, download);
}

/**
 * Export ONLY the Shoot Day Cheat Sheet as a complete, paginated reference PDF.
 */
export async function exportCheatSheetPdf(
  rawSubmission: SubmissionRecord,
  cheatSheetTextProp?: string,
  download: PdfDownloadHandler = downloadBlob
) {
  const [submission, { jsPDF }] = await Promise.all([
    ensureExportMediaResolved(rawSubmission),
    import("jspdf"),
  ]);
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });

  const p1 = submission.partner1 || "Partner 1";
  const p2 = submission.partner2 || "Partner 2";
  const title = `${p1} & ${p2}`;
  const filename = safeDownloadFilename(
    `${submission.displayId || "OAKS"}_${p1}_${p2}_Shoot_Day_Cheat_Sheet`,
    "pdf"
  );
  const left = 16;
  const contentWidth = 178;
  const weddingStr = submission.weddingDate
    ? `Wedding Date: ${submission.weddingDate}`
    : "Wedding Date: TBD";
  const contactStr = [submission.phone, submission.email].filter(Boolean).join("  ·  ");
  addDocumentHeader(
    doc,
    "Shoot Day Cheat Sheet",
    title,
    [weddingStr, contactStr].filter(Boolean).join("  |  "),
    submission.displayId,
    left,
    contentWidth,
    21
  );
  const isOutdatedCheatSheet = Boolean(
    !(cheatSheetTextProp || submission.cheatSheet) ||
      (cheatSheetTextProp || submission.cheatSheet)!.includes("Who will cry first:") ||
      (cheatSheetTextProp || submission.cheatSheet)!.includes("Camera Versatility:") ||
      (cheatSheetTextProp || submission.cheatSheet)!.includes("Quiet Notes & Surprises") ||
      !(cheatSheetTextProp || submission.cheatSheet)!.includes("01 — THE VIBE") ||
      !(cheatSheetTextProp || submission.cheatSheet)!.includes("02 — TOP PRIORITIES") ||
      (isPhaseTwoQuestionnaire(submission.answers) &&
        !(cheatSheetTextProp || submission.cheatSheet)!.includes(
          "07 — COUPLE CONTACTS & VENDORS"
        ))
  );
  const cheatSheetText = isOutdatedCheatSheet
    ? synthesizeCheatSheet(submission.answers)
    : (cheatSheetTextProp || submission.cheatSheet)!;
  const cheatSheetDoc = parseCheatSheetDocument(
    cheatSheetText,
    p1,
    p2,
    submission.answers
  );
  const flow = new PdfTextFlow(doc, "Shoot Day Cheat Sheet", title, left, contentWidth, 50);
  const sectionLayout: PdfSectionLayout = { before: 4, after: 5 };
  const paragraphLayout: PdfFlowOptions = { lineHeight: 5, after: 3 };
  const bulletLayout: PdfBulletLayout = { fontSize: 9, lineHeight: 5.2, after: 2 };

  flow.section("01 — THE VIBE", [250, 248, 245], [176, 141, 87], sectionLayout);
  flow.wrapped(cheatSheetDoc.vibeWords, {
    fontStyle: "bold",
    fontSize: 9.5,
    lineHeight: 5,
    color: [26, 26, 26],
    after: 2,
  });
  flow.wrapped(cheatSheetDoc.vibeDescription, paragraphLayout);

  flow.section("02 — TOP PRIORITIES", [250, 248, 245], [176, 141, 87], sectionLayout);
  cheatSheetDoc.topPriorities.forEach((item) => flow.bullet(item, bulletLayout));

  flow.section("03 — MUST-CAPTURE MOMENTS", [250, 248, 245], [176, 141, 87], sectionLayout);
  cheatSheetDoc.mustCaptureMoments.forEach((item) => flow.bullet(item, bulletLayout));

  const groupedQ10 = getRoleAwareQ10People(submission.answers);
  const normalizedName = (name: string) => name.toLowerCase().trim();
  const inferPersonSide = (
    person: (typeof cheatSheetDoc.importantPeople)[number]
  ): "bride" | "groom" | "shared" => {
    const name = normalizedName(person.name);
    if (
      groupedQ10.bride.members.some((member) => normalizedName(member.name) === name) ||
      groupedQ10.bride.photos.some((photo) => normalizedName(photo.caption || "") === name)
    ) {
      return "bride";
    }
    if (
      groupedQ10.groom.members.some((member) => normalizedName(member.name) === name) ||
      groupedQ10.groom.photos.some((photo) => normalizedName(photo.caption || "") === name)
    ) {
      return "groom";
    }
    if (person.side) return person.side;
    const member = submission.answers.q10_people?.familyMembers?.find(
      (item) => normalizedName(item.name) === name
    );
    if (member?.side === "bride" || member?.side === "groom") {
      const memberSlot = member.side === "bride" ? "partnerA" : "partnerB";
      return groupedQ10.bridePartnerSlot === memberSlot ? "bride" : "groom";
    }
    return "shared";
  };
  const bridePeople = cheatSheetDoc.importantPeople.filter(
    (person) => inferPersonSide(person) === "bride"
  );
  const groomPeople = cheatSheetDoc.importantPeople.filter(
    (person) => inferPersonSide(person) === "groom"
  );
  const sharedPeople = cheatSheetDoc.importantPeople.filter(
    (person) => inferPersonSide(person) === "shared"
  );
  flow.peopleColumns(
    "04 — IMPORTANT PEOPLE",
    bridePeople,
    groomPeople,
    sharedPeople,
    groupedQ10.brideRoleLabel,
    groupedQ10.groomRoleLabel
  );

  if (groupedQ10.legacyTreeNotes) {
    flow.wrapped(`Family tree notes: ${groupedQ10.legacyTreeNotes}`, {
      ...paragraphLayout,
      fontStyle: "italic",
      fontSize: 8.7,
      color: [80, 80, 80],
    });
  }
  if (cheatSheetDoc.importantPeopleNote) {
    flow.wrapped(cheatSheetDoc.importantPeopleNote, {
      ...paragraphLayout,
      fontStyle: "italic",
      fontSize: 8.7,
      color: [80, 80, 80],
    });
  }

  doc.setFont("helvetica", "normal");
  doc.setFontSize(bulletLayout.fontSize || 9);
  const avoidHeight = cheatSheetDoc.pleaseAvoid.reduce(
    (height, item) =>
      height + doc.splitTextToSize(item, contentWidth - 6).length * bulletLayout.lineHeight! + bulletLayout.after!,
    0
  );
  flow.section(
    "05 — PLEASE AVOID",
    [254, 242, 242],
    [185, 28, 28],
    { ...sectionLayout, keepWith: avoidHeight }
  );
  cheatSheetDoc.pleaseAvoid.forEach((item) => flow.bullet(item, bulletLayout));

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.8);
  const workingHeight = cheatSheetDoc.workingWithCouple.reduce(
    (height, item) =>
      height +
      doc.splitTextToSize(`${item.label}: ${item.value}`, contentWidth).length * 5 +
      2.5,
    0
  );
  doc.setFontSize(8.8);
  const technicalContentHeight = cheatSheetDoc.technicalNonNegotiableLines.reduce(
    (height, line) => {
      if (line.kind === "spacer") return height + 3;
      if (line.kind === "bullet") {
        return (
          height +
          doc.splitTextToSize(line.text, contentWidth - 6).length * 5 +
          2.5
        );
      }
      if (line.kind === "label") return height + 6.5;
      return height + doc.splitTextToSize(line.text, contentWidth).length * 5 + 2.5;
    },
    0
  );
  const technicalHeight = cheatSheetDoc.technicalNonNegotiableLines.length
    ? (sectionLayout.before ?? 0) +
      14 +
      technicalContentHeight +
      (sectionLayout.after ?? 0)
    : 0;
  flow.section(
    "06 — WORKING WITH THE COUPLE",
    [250, 248, 245],
    [176, 141, 87],
    { ...sectionLayout, keepWith: workingHeight + technicalHeight }
  );
  cheatSheetDoc.workingWithCouple.forEach((item) => {
    flow.wrapped(`${item.label}: ${item.value}`, {
      fontSize: 8.8,
      lineHeight: 5,
      after: 2.5,
      color: [40, 40, 40],
    });
  });

  if (cheatSheetDoc.technicalNonNegotiable) {
    flow.section(
      "TECHNICAL NON-NEGOTIABLE",
      [255, 249, 238],
      [176, 141, 87],
      { ...sectionLayout, keepWith: technicalContentHeight }
    );
    cheatSheetDoc.technicalNonNegotiableLines.forEach((line) => {
      if (line.kind === "spacer") {
        flow.space(3);
      } else if (line.kind === "bullet") {
        flow.bullet(line.text, {
          marker: line.marker,
          fontSize: 8.8,
          lineHeight: 5,
          after: 2.5,
        });
      } else {
        flow.wrapped(line.text, {
          fontStyle: line.kind === "label" ? "bold" : "normal",
          fontSize: 8.8,
          lineHeight: 5,
          after: line.kind === "label" ? 1.5 : 2.5,
          color: line.kind === "label" ? [140, 112, 67] : [26, 26, 26],
        });
      }
    });
  }

  if (cheatSheetDoc.coupleContacts.length || cheatSheetDoc.vendorContacts.length) {
    flow.section(
      "07 — COUPLE CONTACTS & VENDORS",
      [250, 248, 245],
      [176, 141, 87],
      sectionLayout
    );
    if (cheatSheetDoc.coupleContacts.length) {
      flow.wrapped("Couple contacts", { fontStyle: "bold", fontSize: 8.8, lineHeight: 5, after: 1.5 });
      cheatSheetDoc.coupleContacts.forEach((line) => flow.bullet(line, bulletLayout));
    }
    if (cheatSheetDoc.vendorContacts.length) {
      flow.wrapped("Vendors", { fontStyle: "bold", fontSize: 8.8, lineHeight: 5, after: 1.5 });
      cheatSheetDoc.vendorContacts.forEach((line) => flow.bullet(line, bulletLayout));
    }
  }

  addPdfFooters(doc, "Shoot Day Cheat Sheet", left, contentWidth);
  savePdf(doc, filename, download);
}

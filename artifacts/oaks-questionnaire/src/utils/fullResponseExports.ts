import type { jsPDF } from "jspdf";
import pptxgen from "pptxgenjs";
import type { SubmissionRecord } from "../types/questionnaire.ts";
import { STUDIO_NAME } from "../constants.ts";
import {
  hasUnresolvedMediaPaths,
  resolveSubmissionMedia,
} from "../lib/submissions.ts";
import { loadImageAsDataUrl } from "./imageLoader.ts";
import {
  buildFullResponseDetails,
  formatFullResponseTimestamp,
  type FullResponseDetails,
} from "./fullResponseDetails.ts";
import {
  buildFullResponseChapters,
  type FullResponseChapter,
  type FullResponseMedia,
} from "./fullResponseContent.ts";

export interface FullResponseExportData {
  title: string;
  displayId: string;
  coupleTitle: string;
  details: FullResponseDetails;
  chapters: FullResponseChapter[];
}

export interface LoadedExportImage {
  data: string;
  width: number;
  height: number;
}

export type ExportMediaMap = Map<string, LoadedExportImage>;
export type FullResponseDownloadHandler = (blob: Blob, filename: string) => void;

const PDF_LEFT = 16;
const PDF_WIDTH = 178;
const PDF_BOTTOM = 276;
const GOLD: [number, number, number] = [176, 141, 87];
const INK: [number, number, number] = [26, 26, 26];
const MUTED: [number, number, number] = [100, 96, 89];

function displayName(value: string | undefined, fallback: string): string {
  return value?.trim() || fallback;
}

export function buildFullResponseExportData(
  submission: SubmissionRecord,
): FullResponseExportData {
  const partner1 = displayName(submission.answers.partner1 || submission.partner1, "Partner 1");
  const partner2 = displayName(submission.answers.partner2 || submission.partner2, "Partner 2");
  return {
    title: "Full Questionnaire Responses",
    displayId: submission.displayId || "Unnumbered",
    coupleTitle: `${partner1} & ${partner2}`,
    details: buildFullResponseDetails(submission),
    chapters: buildFullResponseChapters(submission),
  };
}

function safeFilename(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "OAKS";
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

function collectMedia(chapters: FullResponseChapter[]): FullResponseMedia[] {
  const seen = new Set<string>();
  return chapters.flatMap((chapter) =>
    chapter.questions.flatMap((question) =>
      question.images.filter((image) => {
        if (seen.has(image.src)) return false;
        seen.add(image.src);
        return true;
      }),
    ),
  );
}

async function loadImageForExport(src: string): Promise<LoadedExportImage | null> {
  const loaded = await loadImageAsDataUrl(src);
  if (!loaded) return null;

  try {
    const image = new Image();
    image.src = loaded;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.fillStyle = "#FFFFFF";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0);
    return {
      data: canvas.toDataURL("image/jpeg", 0.9),
      width: image.naturalWidth,
      height: image.naturalHeight,
    };
  } catch {
    return null;
  }
}

async function loadExportImages(
  chapters: FullResponseChapter[],
): Promise<ExportMediaMap> {
  const media = collectMedia(chapters);
  const queue = [...media];
  const loaded = new Map<string, LoadedExportImage>();
  await Promise.all(
    Array.from({ length: Math.min(4, queue.length) }, async () => {
      let item: FullResponseMedia | undefined;
      while ((item = queue.shift())) {
        const image = await loadImageForExport(item.src);
        if (image) loaded.set(item.src, image);
      }
    }),
  );
  return loaded;
}

async function resolveSubmissionForExport(
  submission: SubmissionRecord,
): Promise<SubmissionRecord> {
  if (!hasUnresolvedMediaPaths(submission)) return submission;
  try {
    return await resolveSubmissionMedia(submission);
  } catch {
    return submission;
  }
}

function getUnavailableMediaLabels(
  data: FullResponseExportData,
  images: ExportMediaMap,
): Map<number, string[]> {
  const unavailable = new Map<number, string[]>();
  for (const chapter of data.chapters) {
    for (const question of chapter.questions) {
      const labels = question.images
        .filter((image) => !images.has(image.src))
        .map((image) => image.label);
      if (labels.length) unavailable.set(question.internalStep, labels);
    }
  }
  return unavailable;
}

class PdfResponseFlow {
  y = 22;

  constructor(
    private readonly doc: jsPDF,
    private readonly data: FullResponseExportData,
  ) {
    this.addRunningHeader(false);
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(21);
    this.doc.setTextColor(...INK);
    this.doc.text(data.coupleTitle, PDF_LEFT, 28);
    this.doc.setFont("helvetica", "normal");
    this.doc.setFontSize(9);
    this.doc.setTextColor(...MUTED);
    this.doc.text(`${data.displayId} · Full Questionnaire Responses`, PDF_LEFT, 35);
    this.doc.setDrawColor(229, 221, 210);
    this.doc.line(PDF_LEFT, 39, PDF_LEFT + PDF_WIDTH, 39);
    this.y = 46;
  }

  private addRunningHeader(continuation: boolean) {
    if (continuation) this.doc.addPage();
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(8);
    this.doc.setTextColor(...GOLD);
    this.doc.text(
      `${STUDIO_NAME.toUpperCase()} · FULL QUESTIONNAIRE RESPONSES`,
      PDF_LEFT,
      13,
    );
    this.doc.setFont("helvetica", "normal");
    this.doc.setTextColor(...MUTED);
    this.doc.text(this.data.coupleTitle, PDF_LEFT + PDF_WIDTH, 13, {
      align: "right",
    });
    this.doc.setDrawColor(229, 221, 210);
    this.doc.line(PDF_LEFT, 17, PDF_LEFT + PDF_WIDTH, 17);
    if (continuation) this.y = 24;
  }

  private ensureRoom(height: number) {
    if (this.y + height <= PDF_BOTTOM) return;
    this.addRunningHeader(true);
  }

  private wrapped(
    value: string,
    options: {
      size?: number;
      bold?: boolean;
      color?: [number, number, number];
      lineHeight?: number;
      after?: number;
    } = {},
  ) {
    const {
      size = 9,
      bold = false,
      color = INK,
      lineHeight = 4.4,
      after = 1.5,
    } = options;
    this.doc.setFont("helvetica", bold ? "bold" : "normal");
    this.doc.setFontSize(size);
    this.doc.setTextColor(...color);
    const lines = this.doc.splitTextToSize(value, PDF_WIDTH) as string[];
    for (const line of lines) {
      this.ensureRoom(lineHeight);
      this.doc.text(line, PDF_LEFT, this.y);
      this.y += lineHeight;
    }
    this.y += after;
  }

  section(title: string) {
    this.ensureRoom(15);
    this.doc.setFillColor(250, 248, 245);
    this.doc.setDrawColor(229, 221, 210);
    this.doc.roundedRect(PDF_LEFT, this.y, PDF_WIDTH, 8.5, 1.5, 1.5, "FD");
    this.doc.setFont("helvetica", "bold");
    this.doc.setFontSize(9);
    this.doc.setTextColor(...GOLD);
    this.doc.text(title, PDF_LEFT + 3, this.y + 5.7);
    this.y += 12;
  }

  addDetails(details: FullResponseDetails) {
    this.section("Couple details");
    for (const row of details.rows) {
      this.wrapped(`${row.label}: ${row.value}`, { size: 8.7, after: 0.8 });
    }
    if (details.fillMode === "separate") {
      for (const partner of details.partners) {
        this.wrapped(
          `${partner.label} — ${partner.role} · ${partner.name} · Progress: ${partner.completion} · Last saved: ${formatFullResponseTimestamp(partner.lastSavedAt)}`,
          { size: 8.5, after: 1 },
        );
      }
    }
    this.y += 2;
  }

  addQuestion(
    number: number,
    prompt: string,
    answerLines: string[],
    missingMedia: string[],
  ) {
    this.ensureRoom(18);
    this.wrapped(`Q${number}. ${prompt}`, {
      size: 10,
      bold: true,
      color: GOLD,
      lineHeight: 5,
      after: 1.5,
    });
    for (const line of [...answerLines, ...missingMedia.map((label) => `${label}: Image could not be embedded.`)]) {
      this.wrapped(line, { size: 8.7, lineHeight: 4.4 });
    }
    this.y += 2;
  }

  async addImage(
    image: FullResponseMedia,
    loaded: LoadedExportImage,
  ) {
    this.wrapped(image.label, { size: 8, bold: true, color: MUTED });
    const maxWidth = PDF_WIDTH;
    const maxHeight = 105;
    const scale = Math.min(maxWidth / loaded.width, maxHeight / loaded.height);
    const width = loaded.width * scale;
    const height = loaded.height * scale;
    this.ensureRoom(height + 5);
    this.doc.addImage(
      loaded.data,
      "JPEG",
      PDF_LEFT,
      this.y,
      width,
      height,
      undefined,
      "FAST",
    );
    this.y += height + 5;
  }

  addFooters() {
    const pages = this.doc.getNumberOfPages();
    for (let page = 1; page <= pages; page++) {
      this.doc.setPage(page);
      this.doc.setDrawColor(229, 221, 210);
      this.doc.line(PDF_LEFT, 284, PDF_LEFT + PDF_WIDTH, 284);
      this.doc.setFont("helvetica", "normal");
      this.doc.setFontSize(7);
      this.doc.setTextColor(...MUTED);
      this.doc.text(`${STUDIO_NAME} · Full Questionnaire Responses`, PDF_LEFT, 289);
      this.doc.text(`${page} / ${pages}`, PDF_LEFT + PDF_WIDTH, 289, {
        align: "right",
      });
    }
  }
}

export async function exportFullResponsePdf(
  rawSubmission: SubmissionRecord,
  download: FullResponseDownloadHandler = downloadBlob,
): Promise<void> {
  const submission = await resolveSubmissionForExport(rawSubmission);
  const data = buildFullResponseExportData(submission);
  const images = await loadExportImages(data.chapters);
  const unavailable = getUnavailableMediaLabels(data, images);
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const flow = new PdfResponseFlow(doc, data);
  flow.addDetails(data.details);

  for (const chapter of data.chapters) {
    flow.section(chapter.title);
    for (const question of chapter.questions) {
      flow.addQuestion(
        question.number,
        question.prompt,
        question.answerLines,
        unavailable.get(question.internalStep) || [],
      );
      for (const image of question.images) {
        const loaded = images.get(image.src);
        if (loaded) await flow.addImage(image, loaded);
      }
    }
  }

  flow.addFooters();
  doc.setProperties({
    title: data.title,
    subject: data.coupleTitle,
    author: STUDIO_NAME,
  });
  const filename = `OAKS_Full_Responses_${safeFilename(data.displayId)}_${safeFilename(data.coupleTitle)}.pdf`;
  download(doc.output("blob") as Blob, filename);
}

function chunksForSlide(value: string, maxLength = 1800): string[] {
  if (value.length <= maxLength) return [value];
  const words = value.split(/\s+/);
  const chunks: string[] = [];
  let current = "";
  for (const word of words) {
    if (word.length > maxLength) {
      if (current) chunks.push(current);
      current = "";
      for (let offset = 0; offset < word.length; offset += maxLength) {
        chunks.push(word.slice(offset, offset + maxLength));
      }
      continue;
    }
    if (current && `${current} ${word}`.length > maxLength) {
      chunks.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function containBox(
  width: number,
  height: number,
  x: number,
  y: number,
  boxWidth: number,
  boxHeight: number,
) {
  const scale = Math.min(boxWidth / width, boxHeight / height);
  const w = width * scale;
  const h = height * scale;
  return {
    x: x + (boxWidth - w) / 2,
    y: y + (boxHeight - h) / 2,
    w,
    h,
  };
}

function addPptxHeader(
  slide: pptxgen.Slide,
  data: FullResponseExportData,
  title: string,
  subtitle?: string,
) {
  slide.background = { color: "FFFFFF" };
  slide.addText(`${STUDIO_NAME.toUpperCase()} · FULL QUESTIONNAIRE RESPONSES`, {
    x: 0.55,
    y: 0.32,
    w: 12.2,
    h: 0.22,
    fontFace: "Arial",
    fontSize: 8,
    bold: true,
    color: "B08D57",
    margin: 0,
  });
  slide.addText(title, {
    x: 0.55,
    y: 0.76,
    w: 12.2,
    h: 0.55,
    fontFace: "Georgia",
    fontSize: 24,
    bold: true,
    color: "1A1A1A",
    margin: 0,
    breakLine: false,
    fit: "shrink",
  });
  if (subtitle) {
    slide.addText(subtitle, {
      x: 0.55,
      y: 1.34,
      w: 12.2,
      h: 0.3,
      fontFace: "Arial",
      fontSize: 10,
      color: "777168",
      margin: 0,
    });
  }
  slide.addShape("line", {
    x: 0.55,
    y: 1.78,
    w: 12.2,
    h: 0,
    line: { color: "E5DDD2", width: 1 },
  });
}

export function renderFullResponsePptx(
  data: FullResponseExportData,
  images: ExportMediaMap = new Map(),
): pptxgen {
  const pptx = new pptxgen();
  pptx.layout = "LAYOUT_WIDE";
  pptx.author = STUDIO_NAME;
  pptx.subject = data.title;
  pptx.title = `${data.coupleTitle} — ${data.title}`;
  pptx.theme = {
    headFontFace: "Georgia",
    bodyFontFace: "Arial",
  };
  const slides: pptxgen.Slide[] = [];
  const first = pptx.addSlide();
  slides.push(first);
  addPptxHeader(first, data, data.coupleTitle, `${data.displayId} · Full Questionnaire Responses`);
  first.addText("Couple details", {
    x: 0.65,
    y: 2.08,
    w: 12,
    h: 0.35,
    fontFace: "Georgia",
    fontSize: 17,
    bold: true,
    color: "8C7043",
    margin: 0,
  });
  const detailText = data.details.rows
    .map((row) => `${row.label}: ${row.value}`)
    .join("\n");
  first.addText(detailText, {
    x: 0.75,
    y: 2.53,
    w: 5.75,
    h: 3.55,
    fontFace: "Arial",
    fontSize: 13,
    color: "292929",
    breakLine: false,
    valign: "top",
    margin: 0.12,
    fit: "shrink",
    paraSpaceAfter: 7,
    bullet: false,
  });
  if (data.details.fillMode === "separate") {
    const partnerText = data.details.partners
      .map((partner) =>
        [
          `${partner.label} · ${partner.role}`,
          partner.name,
          `Progress: ${partner.completion}`,
          `Last saved: ${formatFullResponseTimestamp(partner.lastSavedAt)}`,
        ].join("\n"),
      )
      .join("\n\n");
    first.addShape("roundRect", {
      x: 6.9,
      y: 2.48,
      w: 5.65,
      h: 3.65,
      rectRadius: 0.08,
      fill: { color: "FAF8F5" },
      line: { color: "E8DFD3", width: 1 },
    });
    first.addText(partnerText, {
      x: 7.15,
      y: 2.72,
      w: 5.15,
      h: 3.2,
      fontFace: "Arial",
      fontSize: 12,
      color: "292929",
      breakLine: false,
      valign: "top",
      margin: 0,
      fit: "shrink",
      paraSpaceAfter: 8,
    });
  }

  const unavailable = getUnavailableMediaLabels(data, images);
  for (const chapter of data.chapters) {
    for (const question of chapter.questions) {
      const missing = (unavailable.get(question.internalStep) || [])
        .map((label) => `${label}: Image could not be embedded.`);
      const content = [...question.answerLines, ...missing].join("\n");
      const chunks = chunksForSlide(content);
      chunks.forEach((chunk, chunkIndex) => {
        const slide = pptx.addSlide();
        slides.push(slide);
        addPptxHeader(
          slide,
          data,
          `${chapter.title} · Q${question.number}`,
          chunkIndex ? `${question.prompt} (continued)` : question.prompt,
        );
        slide.addText(chunk, {
          x: 0.72,
          y: 2.08,
          w: 11.9,
          h: 4.95,
          fontFace: "Arial",
          fontSize: 15,
          color: "292929",
          breakLine: false,
          valign: "top",
          margin: 0.12,
          fit: "shrink",
          paraSpaceAfter: 8,
        });
      });

      const availableMedia = question.images.filter((image) => images.has(image.src));
      for (let offset = 0; offset < availableMedia.length; offset += 4) {
        const slide = pptx.addSlide();
        slides.push(slide);
        addPptxHeader(
          slide,
          data,
          `${chapter.title} · Q${question.number} attachments`,
          question.prompt,
        );
        availableMedia.slice(offset, offset + 4).forEach((media, index) => {
          const image = images.get(media.src)!;
          const position = offset + index;
          const column = position % 2;
          const row = Math.floor(index / 2);
          const box = containBox(
            image.width,
            image.height,
            0.7 + column * 6.1,
            2.15 + row * 2.35,
            5.65,
            1.8,
          );
          slide.addImage({
            data: image.data,
            x: box.x,
            y: box.y,
            w: box.w,
            h: box.h,
            altText: media.label,
          });
          slide.addText(media.label, {
            x: 0.7 + column * 6.1,
            y: 4.02 + row * 2.35,
            w: 5.65,
            h: 0.22,
            fontFace: "Arial",
            fontSize: 9,
            color: "777168",
            margin: 0,
            fit: "shrink",
          });
        });
      }
    }
  }

  slides.forEach((slide, index) => {
    slide.addText(`${data.displayId} · ${index + 1} / ${slides.length}`, {
      x: 10.4,
      y: 7.12,
      w: 2.25,
      h: 0.18,
      fontFace: "Arial",
      fontSize: 8,
      color: "777168",
      align: "right",
      margin: 0,
    });
  });

  return pptx;
}

export async function exportFullResponsePptx(
  rawSubmission: SubmissionRecord,
): Promise<void> {
  const submission = await resolveSubmissionForExport(rawSubmission);
  const data = buildFullResponseExportData(submission);
  const images = await loadExportImages(data.chapters);
  const pptx = renderFullResponsePptx(data, images);
  const blob = await pptx.write({ outputType: "blob" }) as Blob;
  const filename = `OAKS_Full_Responses_${safeFilename(data.displayId)}_${safeFilename(data.coupleTitle)}.pptx`;
  downloadBlob(blob, filename);
}


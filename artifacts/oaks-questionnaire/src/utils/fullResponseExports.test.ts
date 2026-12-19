import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  QuestionnaireAnswers,
  SubmissionRecord,
} from "../types/questionnaire.ts";
import { getQuestionSteps } from "../config/questionnaireContent.ts";
import { buildFullResponseChapters } from "./fullResponseContent.ts";
import {
  buildFullResponseExportData,
  exportFullResponsePdf,
  renderFullResponsePptx,
} from "./fullResponseExports.ts";

function makeSubmission(
  answers: Partial<QuestionnaireAnswers> = {},
  overrides: Partial<SubmissionRecord> = {},
): SubmissionRecord {
  const savedAnswers = {
    partner1: "Asha",
    partner2: "Dev",
    q10_people: { familyMembers: [], treeNotes: "" },
    ...answers,
  } as QuestionnaireAnswers;
  return {
    id: "full-response-export-test",
    displayId: "#028",
    partner1: "Asha",
    partner2: "Dev",
    weddingDate: "2027-02-14",
    phone: "+91 90000 00000",
    email: "asha@example.test",
    submittedAt: "2026-12-19T00:00:00.000Z",
    answers: savedAnswers,
    ...overrides,
  } as SubmissionRecord;
}

function populatedPhaseTwoAnswers(): Partial<QuestionnaireAnswers> {
  return {
    questionnaireVersion: 3,
    fillMode: "separate",
    partnerRoles: { partnerA: "Bride", partnerB: "Groom" },
    q1_calls: { aCallsB: "Devi", bCallsA: "Ash" },
    couplePhotoUrl: "data:image/png;base64,ZmFrZQ==",
    coupleAddress: "Pune",
    q2_workPassion: { partnerA: "Architect", partnerB: "Teacher" },
    q5_threeWords: ["Kind", "Funny", "Curious"],
    q9_proposal: { choice: "story", story: "On the coast." },
    q10_people: {
      familyMembers: [
        {
          id: "vip-1",
          name: "Anya",
          relationship: "Sister",
          side: "bride",
          mustCapture: true,
          photoUrl: "data:image/png;base64,ZmFrZQ==",
        },
      ],
      treeNotes: "",
    },
    q11_filmFeel: { selected: ["Candid", "Warm"], other: "" },
    partnerAnswers: {
      partnerA: { q11_filmFeel: { selected: ["Candid"], other: "" } },
      partnerB: { q11_filmFeel: { selected: ["Warm"], other: "" } },
    },
    filmSongPreferences: "A soft acoustic track.",
    q12_references: {
      links: ["https://example.test/reference"],
      videoLinks: ["https://youtu.be/example"],
      images: [],
      notes: "Soft, natural light.",
    },
    wardrobe: {
      bride: { notes: "Ivory silk", links: [], photos: ["data:image/png;base64,ZmFrZQ=="] },
      groom: { notes: "Classic black", links: [], photos: [] },
    },
    wardrobeEvents: [
      {
        id: "haldi",
        name: "Haldi",
        partnerA: { designerName: "Studio One" },
      },
    ],
    decorEvents: [
      {
        id: "wedding",
        name: "Wedding",
        links: [],
        images: [],
        notes: "Marigolds and ivory.",
      },
    ],
    q13_tone: { selected: ["Joyful"], other: "" },
    q14_moments: { selected: ["First look"], other: "" },
    q15_avoidShooting: "No staged crowd shots.",
    q16_nonNegotiables: "Keep the vows audible.",
    q17_emotional: "Both of us.",
    q18_cameraVersatility: "Comfortable",
    choosingOaks: "Your documentary style.",
    q20_guidanceComfort: "Gentle direction.",
    q21_comfortTips: { selected: ["Take breaks"], notes: "Keep water nearby." },
    q22_futureFeeling: "Connected and joyful.",
    primaryContact: {
      role: "Bride",
      name: "Asha",
      phone: "+91 90000 00000",
    },
    loveStoryNarrative: "We met at a bookshop.",
    q23_oneLastThing: { notes: "Please include our dog.", images: [] },
    vendorForm: {
      weddingDecorator: { businessName: "Petal House", contactNumber: "+91 11111" },
    },
  };
}

async function capturePdf(submission: SubmissionRecord) {
  let captured: { blob: Blob; filename: string } | undefined;
  await exportFullResponsePdf(submission, (blob, filename) => {
    captured = { blob, filename };
  });
  assert.ok(captured);

  const outputDir = mkdtempSync(join(tmpdir(), "oaks-full-response-pdf-"));
  const pdfPath = join(outputDir, captured.filename);
  writeFileSync(pdfPath, Buffer.from(await captured.blob.arrayBuffer()));
  try {
    return {
      filename: captured.filename,
      text: execFileSync("pdftotext", [pdfPath, "-"], {
        encoding: "utf8",
        maxBuffer: 20 * 1024 * 1024,
      }),
      pageCount: Number(
        execFileSync("pdfinfo", [pdfPath], { encoding: "utf8" })
          .match(/^Pages:\s+(\d+)/m)?.[1] || 0,
      ),
      bytes: readFileSync(pdfPath).length,
    };
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
}

test("full-response content follows each questionnaire version and preserves saved answer/media references", () => {
  const phaseTwo = makeSubmission(populatedPhaseTwoAnswers(), {
    recoveredFromDraft: true,
  });
  const chapters = buildFullResponseChapters(phaseTwo);
  const questions = chapters.flatMap((chapter) => chapter.questions);
  const steps = questions.map((question) => question.internalStep);

  assert.deepEqual(steps, [...getQuestionSteps(phaseTwo.answers)]);
  assert.ok(questions.some((question) => question.prompt === "Couple photo"));
  assert.ok(questions.some((question) => question.prompt === "Wedding vendors"));
  assert.ok(questions.some((question) => question.answerLines.some((line) => line.includes("Architect"))));
  assert.ok(questions.some((question) => question.answerLines.includes("Asha: Candid")));
  assert.ok(questions.some((question) => question.answerLines.includes("Dev: Warm")));
  assert.ok(questions.some((question) => question.answerLines.includes("Links: https://example.test/reference")));
  assert.ok(questions.some((question) => question.answerLines.includes("Wedding notes: Marigolds and ivory.")));
  assert.ok(questions.some((question) => question.images.some((image) => image.label.includes("Couple photo"))));
  assert.ok(questions.some((question) => question.images.some((image) => image.label.includes("VIP"))));

  const legacy = makeSubmission({
    questionnaireVersion: 1,
    q1_calls: { aCallsB: "Sunny", bCallsA: "Moon" },
    q3_firstMeet: "At university.",
    loveStoryNarrative: "A longer story.",
    q10_people: { familyMembers: [], treeNotes: "" },
  });
  const legacyChapters = buildFullResponseChapters(legacy);
  const legacyStory = legacyChapters.find((chapter) => chapter.title === "Your Story");
  const legacyFinal = legacyChapters.find((chapter) => chapter.title === "One Last Thing");
  assert.ok(legacyStory?.questions.some((question) => question.internalStep === 3));
  assert.ok(!legacyStory?.questions.some((question) => question.internalStep === 26));
  assert.ok(legacyFinal?.questions.some((question) => question.internalStep === 26));
  assert.ok(
    legacyFinal?.questions
      .find((question) => question.internalStep === 26)
      ?.answerLines.includes("Answer: A longer story."),
  );
});

test("PDF and PPTX full-response downloads include the same details block and complete answers", async () => {
  const submission = makeSubmission({
    ...populatedPhaseTwoAnswers(),
    couplePhotoUrl: undefined,
    q10_people: { familyMembers: [], treeNotes: "" },
    q2_workPassion: { partnerA: "PDF_ANSWER_SENTINEL", partnerB: "PPTX_ANSWER_SENTINEL" },
  });

  const pdf = await capturePdf(submission);
  assert.match(pdf.filename, /Full_Responses/);
  assert.ok(pdf.pageCount >= 2);
  assert.ok(pdf.bytes > 2_000);
  assert.ok(pdf.text.includes("Couple details"));
  assert.ok(pdf.text.includes("Wedding date: 2027-02-14"));
  assert.ok(pdf.text.includes("Fill mode: Separate"));
  assert.ok(pdf.text.includes("PDF_ANSWER_SENTINEL"));
  assert.ok(pdf.text.includes("PPTX_ANSWER_SENTINEL"));
  assert.ok(pdf.text.includes("Wedding vendors"));

  const data = buildFullResponseExportData(submission);
  const pptx = renderFullResponsePptx(data);
  const bytes = await pptx.write({ outputType: "nodebuffer" });
  const outputDir = mkdtempSync(join(tmpdir(), "oaks-full-response-pptx-"));
  const pptxPath = join(outputDir, "responses.pptx");
  writeFileSync(pptxPath, bytes as Buffer);
  try {
    const slides = execFileSync("unzip", ["-Z1", pptxPath])
      .toString()
      .split("\n")
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
    const xml = execFileSync("unzip", ["-p", pptxPath, "ppt/slides/slide*.xml"]).toString();
    assert.ok(slides.length >= 10);
    assert.ok(xml.includes("Couple details"));
    assert.ok(xml.includes("Wedding date"));
    assert.ok(xml.includes("PDF_ANSWER_SENTINEL"));
    assert.ok(xml.includes("PPTX_ANSWER_SENTINEL"));
    assert.ok(xml.includes("Wedding vendors"));
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
});

test("missing and older metadata remains explicit instead of assuming a fill mode", () => {
  const oldSubmission = makeSubmission(
    { questionnaireVersion: 1 } as Partial<QuestionnaireAnswers>,
    {
      fillMode: undefined,
      weddingDate: "",
      phone: "",
      email: "",
      recoveredFromDraft: true,
      partnerProgress: undefined,
    },
  );
  const data = buildFullResponseExportData(oldSubmission);
  const detailValues = data.details.rows.map((row) => row.value);

  assert.ok(detailValues.includes("Not provided"));
  assert.equal(data.details.fillMode, null);
  assert.equal(data.details.rows.find((row) => row.label === "Fill mode")?.value, "Not provided");
  assert.ok(data.chapters.some((chapter) => chapter.title === "One Last Thing"));
});

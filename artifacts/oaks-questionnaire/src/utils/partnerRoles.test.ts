import test from "node:test";
import assert from "node:assert/strict";
import type { SubmissionRecord } from "../types/questionnaire.ts";
import { buildMoodboardDocument } from "../moodboard/document.ts";
import { createInitialAnswers, sanitizeAnswers } from "./answerSanitization.ts";
import { synthesizeCheatSheet } from "./cheatSheetGenerator.ts";
import { synthesizeEditorialBrief } from "./editorialBriefGenerator.ts";
import { generateBriefSummary } from "./briefGenerator.ts";
import { synthesizeInterviewQuestions } from "./interviewQuestionsGenerator.ts";
import {
  getRoleAwareQ10People,
  getRoleAwareWardrobe,
} from "./partnerRoles.ts";
import { buildNormalizedPhotoReport } from "./photoStatusSummary.ts";

test("explicit partner roles relabel Q10 and wardrobe outputs without moving answers or photos", () => {
  const answers = createInitialAnswers();
  answers.partner1 = "Ishan";
  answers.partner2 = "Nikita";
  answers.partnerRoles = { partnerA: "Groom", partnerB: "Bride" };
  assert.deepEqual(sanitizeAnswers(answers).partnerRoles, answers.partnerRoles);
  answers.q10_people.familyMembers = [
    {
      id: "ishan-family",
      name: "Ishan's parent",
      relationship: "Mother",
      side: "bride",
      mustCapture: false,
      photoUrl: "https://storage.googleapis.com/oaks/ishan-family-photo.jpg",
    },
    {
      id: "nikita-family",
      name: "Nikita's parent",
      relationship: "Father",
      side: "groom",
      mustCapture: false,
      photoUrl: "https://storage.googleapis.com/oaks/nikita-family-photo.jpg",
    },
  ];
  answers.wardrobe = {
    bride: { notes: "Ishan outfit notes", links: [], photos: ["https://storage.googleapis.com/oaks/ishan-outfit.jpg"] },
    groom: { notes: "Nikita outfit notes", links: [], photos: ["https://storage.googleapis.com/oaks/nikita-outfit.jpg"] },
  };
  const originalQ10 = JSON.stringify(answers.q10_people);
  const originalWardrobe = JSON.stringify(answers.wardrobe);

  const q10 = getRoleAwareQ10People(answers);
  const wardrobe = getRoleAwareWardrobe(answers);
  const photoReport = buildNormalizedPhotoReport(answers);
  const photoReportWithLegacyLabel = buildNormalizedPhotoReport(answers, {
    oldRoleLabel: {
      id: "oldRoleLabel",
      category: "bride_vip",
      label: "Bride's Side VIP Photo (Q10)",
      status: "failed",
      errorCode: "storage/upload-failed",
      updatedAt: "2026-12-10T00:00:00.000Z",
    },
  });
  assert.equal(q10.groom.members[0].name, "Ishan's parent");
  assert.equal(q10.bride.members[0].name, "Nikita's parent");
  assert.deepEqual(wardrobe.groom.photos, ["https://storage.googleapis.com/oaks/ishan-outfit.jpg"]);
  assert.deepEqual(wardrobe.bride.photos, ["https://storage.googleapis.com/oaks/nikita-outfit.jpg"]);
  assert.ok(photoReport.items.some((item) => item.label.includes("Groom's Side VIP Photo")));
  assert.ok(photoReport.items.some((item) => item.label.includes("Bride's Side VIP Photo")));
  assert.ok(photoReport.items.some((item) => item.label === "Groom's Wardrobe Photo (Q13)"));
  assert.ok(photoReport.items.some((item) => item.label === "Bride's Wardrobe Photo (Q13)"));
  assert.match(
    photoReportWithLegacyLabel.items.find((item) => item.id === "oldRoleLabel")?.label || "",
    /^Groom's Side VIP Photo \(Q10\)/
  );

  const editorial = synthesizeEditorialBrief(answers);
  const cheatSheet = synthesizeCheatSheet(answers);
  const shortBrief = generateBriefSummary("OAKS", answers);
  const interview = synthesizeInterviewQuestions(answers, "reception");
  for (const output of [editorial, cheatSheet, shortBrief]) {
    assert.match(output, /Bride's Side[\s\S]*Nikita's parent/);
    assert.match(output, /Groom's Side[\s\S]*Ishan's parent/);
  }
  assert.match(interview, /Ishan first, then Nikita/);
  assert.match(interview, /Nikita, what is something about Ishan/);
  assert.match(interview, /Ishan, what is that one thing about Nikita/);
  assert.match(interview, /as a married couple/);

  const record: SubmissionRecord = {
    id: "role-label-test",
    partner1: "Ishan",
    partner2: "Nikita",
    weddingDate: "2027-01-01",
    phone: "",
    email: "",
    submittedAt: "2026-12-10T00:00:00.000Z",
    answers,
  };
  const moodboard = buildMoodboardDocument(record);
  const groomFamilyPage = moodboard.pages.find(
    (page) => page.section === "family" && page.side === "groom" && page.kind === "family"
  );
  const brideFamilyPage = moodboard.pages.find(
    (page) => page.section === "family" && page.side === "bride" && page.kind === "family"
  );
  assert.equal(groomFamilyPage?.subject, "Ishan");
  assert.equal(groomFamilyPage?.people[0]?.name, "Ishan's parent");
  assert.equal(brideFamilyPage?.subject, "Nikita");
  assert.equal(brideFamilyPage?.people[0]?.name, "Nikita's parent");
  assert.ok(moodboard.pages.some((page) => page.title.includes("Ishan — Groom's wardrobe")));
  assert.ok(moodboard.pages.some((page) => page.title.includes("Nikita — Bride's wardrobe")));

  assert.equal(JSON.stringify(answers.q10_people), originalQ10);
  assert.equal(JSON.stringify(answers.wardrobe), originalWardrobe);
});

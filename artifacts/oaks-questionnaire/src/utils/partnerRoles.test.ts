import test from "node:test";
import assert from "node:assert/strict";
import type { SubmissionRecord } from "../types/questionnaire.ts";
import { buildMoodboardDocument } from "../moodboard/document.ts";
import { buildMoodboardScene } from "../moodboard/layout.ts";
import { createInitialAnswers, sanitizeAnswers } from "./answerSanitization.ts";
import {
  parseCheatSheetDocument,
  synthesizeCheatSheet,
} from "./cheatSheetGenerator.ts";
import { synthesizeEditorialBrief } from "./editorialBriefGenerator.ts";
import { generateBriefSummary } from "./briefGenerator.ts";
import { synthesizeInterviewQuestions } from "./interviewQuestionsGenerator.ts";
import {
  getPartnerRole,
  getPartnerRoleLabel,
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
  assert.equal(q10.brideRoleLabel, "Bride");
  assert.equal(q10.groomRoleLabel, "Groom");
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
  assert.match(interview, /Ishan first, then Nikita/);
  assert.match(interview, /Ishan, what is one thing about Nikita/);
  assert.match(interview, /Nikita, what is one thing about Ishan/);
  assert.doesNotMatch(interview, /\b(?:he|him|his|she|her|hers)\b/i);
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
  const brideFamilyPage = moodboard.pages.find(
    (page) => page.section === "family" && page.side === "bride" && page.kind === "family"
  );
  const groomFamilyPage = moodboard.pages.find(
    (page) => page.section === "family" && page.side === "groom" && page.kind === "family"
  );
  assert.equal(brideFamilyPage?.subject, "Nikita");
  assert.equal(brideFamilyPage?.people[0]?.name, "Nikita's parent");
  assert.equal(groomFamilyPage?.subject, "Ishan");
  assert.equal(groomFamilyPage?.people[0]?.name, "Ishan's parent");
  assert.equal(brideFamilyPage?.roleLabel, "Bride");
  assert.equal(groomFamilyPage?.roleLabel, "Groom");
  assert.ok(moodboard.pages.some((page) => page.title.includes("Ishan — Groom's wardrobe")));
  assert.ok(moodboard.pages.some((page) => page.title.includes("Nikita — Bride's wardrobe")));

  assert.equal(JSON.stringify(answers.q10_people), originalQ10);
  assert.equal(JSON.stringify(answers.wardrobe), originalWardrobe);
});

test("custom partner roles are preserved and labeled across generated documents", () => {
  const answers = createInitialAnswers();
  answers.partner1 = "Alex";
  answers.partner2 = "Sam";
  answers.partnerRoles = { partnerA: "Other", partnerB: "Other" };
  answers.partnerRoleLabels = { partnerA: "Spouse", partnerB: "Partner" };
  answers.q10_people.familyMembers = [
    {
      id: "alex-family",
      name: "Alex's parent",
      relationship: "Mother",
      side: "bride",
      mustCapture: false,
      photoUrl: "https://storage.googleapis.com/oaks/alex-family-photo.jpg",
    },
    {
      id: "sam-family",
      name: "Sam's parent",
      relationship: "Father",
      side: "groom",
      mustCapture: false,
      photoUrl: "https://storage.googleapis.com/oaks/sam-family-photo.jpg",
    },
  ];
  answers.wardrobe = {
    bride: { notes: "Alex outfit notes", links: [], photos: ["https://storage.googleapis.com/oaks/alex-outfit.jpg"] },
    groom: { notes: "Sam outfit notes", links: [], photos: ["https://storage.googleapis.com/oaks/sam-outfit.jpg"] },
  };

  const sanitized = sanitizeAnswers(answers);
  assert.deepEqual(sanitized.partnerRoles, answers.partnerRoles);
  assert.deepEqual(sanitized.partnerRoleLabels, answers.partnerRoleLabels);
  assert.equal(getPartnerRoleLabel(sanitized, "partnerA"), "Spouse");
  assert.equal(getPartnerRoleLabel(sanitized, "partnerB"), "Partner");

  const q10 = getRoleAwareQ10People(sanitized);
  const wardrobe = getRoleAwareWardrobe(sanitized);
  assert.equal(q10.brideRoleLabel, "Spouse");
  assert.equal(q10.groomRoleLabel, "Partner");
  assert.equal(wardrobe.brideRoleLabel, "Spouse");
  assert.equal(wardrobe.groomRoleLabel, "Partner");

  const editorial = synthesizeEditorialBrief(sanitized);
  const cheatSheet = synthesizeCheatSheet(sanitized);
  const parsedCheatSheet = parseCheatSheetDocument(cheatSheet, "Alex", "Sam", sanitized);
  const shortBrief = generateBriefSummary("OAKS", sanitized);
  const interview = synthesizeInterviewQuestions(sanitized);
  for (const output of [editorial, cheatSheet, shortBrief]) {
    assert.match(output, /Spouse's Side[\s\S]*Alex's parent/);
    assert.match(output, /Partner's Side[\s\S]*Sam's parent/);
  }
  assert.match(interview, /Spouse and Partner individually/);
  assert.match(interview, /Alex, what is one thing about Sam/);
  assert.doesNotMatch(interview, /\b(?:he|him|his|she|her|hers)\b/i);
  assert.equal(parsedCheatSheet.importantPeople.find((person) => person.name === "Alex's parent")?.side, "bride");
  assert.equal(parsedCheatSheet.importantPeople.find((person) => person.name === "Sam's parent")?.side, "groom");

  const record: SubmissionRecord = {
    id: "custom-role-label-test",
    partner1: "Alex",
    partner2: "Sam",
    weddingDate: "2027-01-01",
    phone: "",
    email: "",
    submittedAt: "2026-12-10T00:00:00.000Z",
    answers: sanitized,
  };
  const moodboard = buildMoodboardDocument(record);
  assert.ok(moodboard.pages.some((page) => page.title === "Spouse's Family Tree"));
  assert.ok(moodboard.pages.some((page) => page.title === "Partner's Family Tree"));
  assert.ok(moodboard.pages.some((page) => page.title.includes("Alex — Spouse's wardrobe")));
  assert.ok(moodboard.pages.some((page) => page.title.includes("Sam — Partner's wardrobe")));
  const spousePage = moodboard.pages.find((page) => page.section === "family" && page.roleLabel === "Spouse" && page.kind === "family");
  const spouseScene = spousePage
    ? buildMoodboardScene(spousePage, moodboard.pages.indexOf(spousePage), moodboard.pages.length)
    : null;
  assert.ok(spouseScene?.elements.some((element) => element.type === "text" && element.text === "Spouse"));

  const legacy = createInitialAnswers();
  assert.equal(getPartnerRole(legacy, "partnerA"), "Bride");
  assert.equal(getPartnerRole(legacy, "partnerB"), "Groom");
  assert.equal(Object.hasOwn(sanitizeAnswers(legacy), "partnerRoles"), false);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { QuestionnaireAnswers, SubmissionRecord } from "../types/questionnaire.ts";
import { buildMoodboardDocument } from "../moodboard/document.ts";
import { buildMoodboardScene } from "../moodboard/layout.ts";
import {
  createBlankMoodboardPage,
  duplicateMoodboardPage,
  isMoodboardDocumentOriginal,
  isSupportedVideoLink,
  moveMoodboardPage,
  normalizeMoodboardDocument,
  validateMoodboardDocument,
} from "../moodboard/editableDocument.ts";
import type { MoodboardPage } from "../moodboard/types.ts";

function makeSubmission(): SubmissionRecord {
  return {
    id: "editable-moodboard-test",
    partner1: "Maya",
    partner2: "Leo",
    weddingDate: "2027-01-01",
    phone: "",
    email: "",
    submittedAt: "2026-01-01",
    answers: {
      partner1: "Maya",
      partner2: "Leo",
      weddingDate: "2027-01-01",
      q10_people: { familyMembers: [], treeNotes: "" },
      q12_references: { images: [], links: [], notes: "" },
    } as QuestionnaireAnswers,
  };
}

test("editable document helpers preserve the original submission and count media", () => {
  const submission = makeSubmission();
  const before = JSON.stringify(submission);
  const original = buildMoodboardDocument(submission);
  const first = original.pages[0];
  const copy = duplicateMoodboardPage({
    ...first,
    images: [{ id: "source-img", src: "submissions/test/admin/moodboard-a.jpg", label: "Reference", adminUploaded: true }],
    videos: [{
      id: "source-video",
      label: "Clip",
      sourceType: "upload",
      src: "submissions/test/admin/moodboard-a.mp4",
      posterSrc: "submissions/test/admin/moodboard-a.jpg",
      adminUploaded: true,
      posterAdminUploaded: true,
    }],
  });
  const changed = normalizeMoodboardDocument({ ...original, pages: [...original.pages, copy] });

  assert.notEqual(copy.id, first.id);
  assert.notEqual(copy.images[0].id, "source-img");
  assert.notEqual(copy.videos[0].id, "source-video");
  assert.equal(changed.imageCount, 1);
  assert.equal(changed.videoCount, 1);
  assert.equal(isMoodboardDocumentOriginal(changed, original), false);
  assert.equal(JSON.stringify(submission), before);
});

test("legacy pages normalize missing video arrays and new pages can be moved safely", () => {
  const source = buildMoodboardDocument(makeSubmission());
  const legacy = structuredClone(source);
  for (const page of legacy.pages) delete (page as Partial<MoodboardPage>).videos;
  const normalized = normalizeMoodboardDocument(legacy);
  assert.ok(normalized.pages.every((page) => Array.isArray(page.videos)));

  const page = createBlankMoodboardPage("inspiration", "Extra details");
  const withPage = normalizeMoodboardDocument({ ...normalized, pages: [...normalized.pages, page] });
  validateMoodboardDocument(withPage);
  const moved = moveMoodboardPage(withPage, page.id, -1);
  assert.equal(moved.pages.at(-2)?.id, page.id);
});

test("video links allow only supported secure providers", () => {
  assert.equal(isSupportedVideoLink("https://youtu.be/example"), true);
  assert.equal(isSupportedVideoLink("https://vimeo.com/12345"), true);
  assert.equal(isSupportedVideoLink("http://vimeo.com/12345"), false);
  assert.equal(isSupportedVideoLink("https://unknown.example/video.mp4"), false);
});

test("scene layout includes all allowed text and keeps private upload clips unlinked in exports", () => {
  const original = buildMoodboardDocument(makeSubmission());
  const page: MoodboardPage = {
    ...original.pages[0],
    kind: "gallery",
    section: "inspiration",
    title: "References",
    subtitle: "",
    images: [],
    videos: [
      { id: "external", label: "Public reference", sourceType: "link", src: "https://youtu.be/example" },
      { id: "private", label: "Private clip", sourceType: "upload", src: "submissions/test/admin/clip.mp4", posterSrc: "submissions/test/admin/poster.jpg", adminUploaded: true },
    ],
    lines: ["First note", "Second note"],
    links: ["https://example.com/one", "https://example.com/two"],
    linkLabels: ["One", "Two"],
    people: [],
  };
  validateMoodboardDocument({ ...original, pages: [page] });
  const scene = buildMoodboardScene(page, 0, 1);
  const texts = scene.elements.filter((element) => element.type === "text");

  assert.ok(texts.some((element) => element.type === "text" && element.text.includes("First note")));
  assert.ok(texts.some((element) => element.type === "text" && element.text.includes("Second note")));
  assert.ok(texts.some((element) => element.type === "text" && element.text.includes("One")));
  assert.ok(texts.some((element) => element.type === "text" && element.text.includes("Two")));
  const openVideoBadges = texts.filter((element) => element.type === "text" && element.text.includes("VIDEO"));
  assert.ok(openVideoBadges.some((element) => element.type === "text" && element.href === "https://youtu.be/example"));
  assert.ok(openVideoBadges.some((element) => element.type === "text" && element.href === undefined));
});

test("document validation rejects duplicate page IDs, unsafe links, and crowded layouts", () => {
  const original = buildMoodboardDocument(makeSubmission());
  const duplicatePages = [original.pages[0], { ...original.pages[0] }];
  assert.throws(() => validateMoodboardDocument({ ...original, pages: duplicatePages }), /unique ID/);

  const unsafePage = { ...original.pages[0], links: ["javascript:alert(1)"] };
  assert.throws(() => validateMoodboardDocument({ ...original, pages: [unsafePage] }), /HTTPS address/);

  const crowdedPage = { ...original.pages[0], kind: "family" as const, lines: ["A", "B"] };
  assert.throws(() => validateMoodboardDocument({ ...original, pages: [crowdedPage] }), /one short note/);
});

test("Storage rules keep moodboard media admin-only without widening couple image uploads", () => {
  const rules = readFileSync(resolve(process.cwd(), "../../storage.rules"), "utf8");
  const createRule = rules.match(/allow create:[\s\S]*?;\s*allow read/ )?.[0] || "";

  assert.match(createRule, /request\.auth\.uid\s*==\s*ownerUid/);
  assert.match(createRule, /image\/jpeg[\s\S]*image\/png[\s\S]*image\/webp/);
  assert.match(createRule, /request\.resource\.size\s*<=\s*15\s*\*\s*1024\s*\*\s*1024/);
  assert.match(createRule, /isAdmin\(\)[\s\S]*video\/mp4[\s\S]*25\s*\*\s*1024\s*\*\s*1024/);
  assert.match(rules, /match\s+\/submissions\/\{allPaths=\*\*\}[\s\S]*?allow read,\s*update,\s*delete:\s*if isAdmin\(\);/);
});

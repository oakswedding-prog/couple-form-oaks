import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { QuestionnaireAnswers, SubmissionRecord } from "../types/questionnaire.ts";
import { buildMoodboardDocument } from "../moodboard/document.ts";
import { buildMoodboardScene } from "../moodboard/layout.ts";
import {
  addMoodboardImageWithContinuation,
  appendMoodboardContinuationPage,
  createBlankMoodboardPage,
  duplicateMoodboardPage,
  findMoodboardContinuationTarget,
  getMoodboardPageVisualLimit,
  isMoodboardDocumentOriginal,
  isSupportedVideoLink,
  moveMoodboardImageToPage,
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

test("image overflow creates ordered same-layout pages and distributes a 25-image batch at page limits", () => {
  const base = buildMoodboardDocument(makeSubmission());
  const originalPage: MoodboardPage = {
    ...base.pages[0],
    id: "inspo-original",
    kind: "gallery",
    section: "inspiration",
    title: "Inspo Pictures",
    subtitle: "Images and captions",
    images: Array.from({ length: 12 }, (_, index) => ({
      id: `existing-${index + 1}`,
      src: `https://images.example/${index + 1}.jpg`,
      label: `Existing ${index + 1}`,
    })),
    videos: [],
    lines: ["Keep this note on the source page."],
    links: ["https://example.com/reference"],
    linkLabels: ["Reference"],
    people: [],
  };
  const fullDocument = normalizeMoodboardDocument({ ...base, pages: [originalPage] });
  assert.equal(getMoodboardPageVisualLimit(originalPage.kind), 12);
  assert.equal(findMoodboardContinuationTarget(fullDocument, originalPage.id), null);

  const emptyContinuation = appendMoodboardContinuationPage(fullDocument, originalPage.id);
  assert.equal(emptyContinuation.document.pages[1].title, "Inspo Pictures (2)");
  assert.equal(emptyContinuation.page.section, originalPage.section);
  assert.equal(emptyContinuation.page.kind, originalPage.kind);
  assert.equal(emptyContinuation.page.subtitle, originalPage.subtitle);
  assert.deepEqual(emptyContinuation.page.lines, []);
  assert.deepEqual(emptyContinuation.page.links, []);
  assert.deepEqual(emptyContinuation.page.people, []);

  const firstBatchImage = { id: "batch-1", src: "https://images.example/batch-1.jpg", label: "Batch 1" };
  const firstPlacement = addMoodboardImageWithContinuation(fullDocument, originalPage.id, firstBatchImage);
  assert.equal(firstPlacement.page.title, "Inspo Pictures (2)");
  assert.equal(firstPlacement.createdPage, true);
  let document = firstPlacement.document;

  for (let index = 2; index <= 25; index++) {
    document = addMoodboardImageWithContinuation(document, originalPage.id, {
      id: `batch-${index}`,
      src: `https://images.example/batch-${index}.jpg`,
      label: `Batch ${index}`,
    }).document;
  }

  assert.equal(document.pages.length, 4);
  assert.deepEqual(document.pages.map((page) => page.title), [
    "Inspo Pictures",
    "Inspo Pictures (2)",
    "Inspo Pictures (3)",
    "Inspo Pictures (4)",
  ]);
  assert.deepEqual(document.pages.map((page) => page.images.length), [12, 12, 12, 1]);
  assert.deepEqual(document.pages[1].images.map((image) => image.id), Array.from({ length: 12 }, (_, index) => `batch-${index + 1}`));
  assert.equal(document.pages[2].images[0].id, "batch-13");
  assert.equal(document.pages[3].images[0].id, "batch-25");
  assert.equal(findMoodboardContinuationTarget(document, originalPage.id)?.title, "Inspo Pictures (4)");
  const exportedScenes = document.pages.map((page, index) => buildMoodboardScene(page, index, document.pages.length));
  assert.equal(exportedScenes.length, 4);
  assert.deepEqual(exportedScenes.map((scene) => scene.elements.filter((element) => element.type === "image").length), [12, 12, 12, 1]);
  validateMoodboardDocument(document);
});

test("continuation pages preserve every supported layout and section without section-specific rules", () => {
  const base = buildMoodboardDocument(makeSubmission());
  const cases: Array<{ kind: MoodboardPage["kind"]; section: MoodboardPage["section"]; limit: number }> = [
    { kind: "gallery", section: "decor", limit: 12 },
    { kind: "gallery", section: "wardrobe", limit: 12 },
    { kind: "gallery", section: "inspiration", limit: 12 },
    { kind: "gallery", section: "family", limit: 12 },
    { kind: "cover", section: "cover", limit: 6 },
    { kind: "divider", section: "decor", limit: 6 },
    { kind: "details", section: "wardrobe", limit: 6 },
    { kind: "family", section: "family", limit: 6 },
  ];

  for (const { kind, section, limit } of cases) {
    const source: MoodboardPage = {
      ...base.pages[0],
      id: `full-${kind}-${section}`,
      kind,
      section,
      title: `${section} ${kind}`,
      subtitle: "Continue this reference",
      images: Array.from({ length: limit }, (_, index) => ({
        id: `${kind}-${section}-${index}`,
        src: `https://images.example/${kind}-${section}-${index}.jpg`,
        label: "Existing reference",
      })),
      videos: [],
      lines: [],
      links: [],
      linkLabels: [],
      people: [],
    };
    const document = normalizeMoodboardDocument({ ...base, pages: [source] });
    const placed = addMoodboardImageWithContinuation(document, source.id, {
      id: `next-${kind}-${section}`,
      src: "https://images.example/next.jpg",
      label: "Next image",
    });
    assert.equal(placed.page.section, section);
    assert.equal(placed.page.kind, kind);
    assert.equal(placed.page.title, `${source.title} (2)`);
    assert.equal(placed.page.images.length, 1);
    assert.equal(placed.createdPage, true);
    assert.equal(placed.document.pages[0].images.length, limit);
    validateMoodboardDocument(placed.document);
  }
});

test("images move only to a same-section, same-layout page with visual space", () => {
  const base = buildMoodboardDocument(makeSubmission());
  const source: MoodboardPage = {
    ...base.pages[0],
    id: "decor-source",
    kind: "gallery",
    section: "decor",
    images: [{ id: "move-me", src: "https://images.example/move.jpg", label: "Move me" }],
    videos: [],
    people: [],
  };
  const target: MoodboardPage = {
    ...source,
    id: "decor-target",
    title: "Decor references (2)",
    continuationOf: source.id,
    continuationIndex: 2,
    images: [],
  };
  const document = normalizeMoodboardDocument({ ...base, pages: [source, target] });
  const moved = moveMoodboardImageToPage(document, source.id, "move-me", target.id);
  assert.equal(moved.pages[0].images.length, 0);
  assert.equal(moved.pages[1].images[0].id, "move-me");

  const fullTarget = { ...target, images: Array.from({ length: 12 }, (_, index) => ({
    id: `target-${index}`,
    src: `https://images.example/target-${index}.jpg`,
    label: `Target ${index}`,
  })) };
  const fullDocument = normalizeMoodboardDocument({ ...base, pages: [source, fullTarget] });
  assert.throws(() => moveMoodboardImageToPage(fullDocument, source.id, "move-me", fullTarget.id), /full/);

  const otherSection = { ...target, id: "inspo-target", section: "inspiration" as const };
  const mismatchedDocument = normalizeMoodboardDocument({ ...base, pages: [source, otherSection] });
  assert.throws(() => moveMoodboardImageToPage(mismatchedDocument, source.id, "move-me", otherSection.id), /same section and layout/);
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

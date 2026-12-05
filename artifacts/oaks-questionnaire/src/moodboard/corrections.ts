import type { SubmissionRecord } from "../types/questionnaire.ts";
import { buildMoodboardDocument } from "./document.ts";
import type {
  MoodboardCorrectionScope,
  MoodboardDocument,
  MoodboardEditPatch,
  MoodboardEditState,
  MoodboardEditValue,
} from "./types.ts";

export const EMPTY_MOODBOARD_EDIT_STATE: MoodboardEditState = {
  schemaVersion: 1,
  revision: 0,
  patches: [],
};

export function moodboardPatchKey(
  target: MoodboardEditPatch["target"],
  entityId: string,
  field: string,
  pageId?: string,
): string {
  return [target, pageId || "", entityId, field].join(":");
}

export function upsertMoodboardPatch(
  patches: MoodboardEditPatch[],
  patch: MoodboardEditPatch,
): MoodboardEditPatch[] {
  const existing = patches.find((item) => item.key === patch.key);
  const next = existing
    ? patches.map((item) =>
        item.key === patch.key
          ? { ...patch, sourceValue: existing.sourceValue }
          : item,
      )
    : [...patches, patch];
  return next.filter((item) => !isNoOp(item));
}

export function removeMoodboardPatch(
  patches: MoodboardEditPatch[],
  key: string,
): MoodboardEditPatch[] {
  return patches.filter((patch) => patch.key !== key);
}

export function isNoOp(patch: MoodboardEditPatch): boolean {
  const { value, sourceValue } = patch;
  if (Array.isArray(value) && Array.isArray(sourceValue)) {
    return value.length === sourceValue.length
      && value.every((item, index) => item === sourceValue[index]);
  }
  return value === sourceValue;
}

export function applyFamilyIdentityCorrections(
  submission: SubmissionRecord,
  patches: MoodboardEditPatch[],
  scopes: MoodboardCorrectionScope[],
): SubmissionRecord {
  const identityFields = new Set(["name", "relationship", "side"]);
  const byKey = new Map(
    patches
      .filter((patch) => patch.target === "person" && scopes.includes(patch.scope) && identityFields.has(patch.field))
      .map((patch) => [`${patch.entityId}:${patch.field}`, patch]),
  );
  if (!byKey.size) return submission;

  const sourcePeople = submission.answers.q10_people?.familyMembers || [];
  const familyMembers = sourcePeople.map((member) => {
    const next = { ...member };
    for (const field of identityFields) {
      const patch = byKey.get(`${member.id}:${field}`);
      if (patch) {
        (next as unknown as Record<string, unknown>)[field] = patch.value;
      }
    }
    return next;
  });

  return {
    ...submission,
    answers: {
      ...submission.answers,
      q10_people: {
        ...submission.answers.q10_people,
        familyMembers,
      },
    },
  };
}

const orderedByPatch = <T extends { id: string }>(
  items: T[],
  order: string[] | undefined,
): T[] => {
  if (!order?.length) return items;
  const index = new Map(order.map((id, position) => [id, position]));
  return [...items].sort((a, b) =>
    (index.get(a.id) ?? Number.MAX_SAFE_INTEGER)
      - (index.get(b.id) ?? Number.MAX_SAFE_INTEGER),
  );
};

export function applyMoodboardDocumentPatches(
  document: MoodboardDocument,
  patches: MoodboardEditPatch[],
): MoodboardDocument {
  const getPatch = (
    target: MoodboardEditPatch["target"],
    entityId: string,
    field: string,
    pageId?: string,
  ) => patches.find((patch) =>
    patch.target === target
    && patch.entityId === entityId
    && patch.field === field
    && (patch.pageId || undefined) === pageId
    && patch.scope === "moodboard",
  );

  let pages = document.pages.map((page) => {
    const title = getPatch("page", page.id, "title")?.value;
    const subtitle = getPatch("page", page.id, "subtitle")?.value;
    const images = orderedByPatch(
      page.images
        .filter((image) => getPatch("image", image.id, "visible", page.id)?.value !== false)
        .map((image) => {
          const label = getPatch("image", image.id, "label", page.id)?.value;
          return typeof label === "string" ? { ...image, label } : image;
        }),
      getPatch("order", page.id, "images")?.value as string[] | undefined,
    );
    const people = orderedByPatch(
      page.people
        .filter((person) => getPatch("person", person.id, "removed")?.value !== true)
        .map((person) => {
          let next = person;
          const name = getPatch("person", person.id, "name")?.value;
          const relationship = getPatch("person", person.id, "relationship")?.value;
          const side = getPatch("person", person.id, "side")?.value;
          const mustCapture = getPatch("person", person.id, "mustCapture")?.value;
          const photoVisible = getPatch("person", person.id, "photoVisible")?.value;
          if (typeof name === "string") next = { ...next, name };
          if (typeof relationship === "string") next = { ...next, relationship };
          if (typeof side === "string") next = { ...next, side: side as typeof next.side };
          if (typeof mustCapture === "boolean") next = { ...next, mustCapture };
          if (photoVisible === false) next = { ...next, photoUrl: undefined };
          return next;
        }),
      getPatch("order", page.id, "people")?.value as string[] | undefined,
    );
    return {
      ...page,
      ...(typeof title === "string" ? { title } : {}),
      ...(typeof subtitle === "string" ? { subtitle } : {}),
      images,
      people,
    };
  });

  pages = pages.filter((page) => {
    if (page.kind === "cover" || page.kind === "divider") return true;
    return page.images.length > 0 || page.lines.length > 0 || page.links.length > 0 || page.people.length > 0;
  });
  const contentSections = new Set(
    pages.filter((page) => page.kind !== "divider").map((page) => page.section),
  );
  pages = pages.filter((page) => page.kind !== "divider" || contentSections.has(page.section));

  return {
    ...document,
    pages,
    imageCount: pages.reduce(
      (count, page) => count + page.images.length + page.people.filter((person) => Boolean(person.photoUrl)).length,
      0,
    ),
    personCount: pages.reduce((count, page) => count + page.people.length, 0),
  };
}

export function getMoodboardOnlyIdentityPatches(
  patches: MoodboardEditPatch[],
): MoodboardEditPatch[] {
  return patches.filter(
    (patch) =>
      patch.target === "person"
      && patch.scope === "moodboard"
      && ["name", "relationship", "side"].includes(patch.field),
  );
}

export interface MoodboardSourceConflict {
  patch: MoodboardEditPatch;
  currentValue: MoodboardEditPatch["value"] | undefined;
}

export function findMoodboardSourceConflicts(
  submission: SubmissionRecord,
  patches: MoodboardEditPatch[],
): MoodboardSourceConflict[] {
  const people = submission.answers.q10_people?.familyMembers || [];
  const byId = new Map(people.map((person) => [person.id, person]));
  const personFields = new Set(["name", "relationship", "side", "mustCapture", "photoVisible", "removed"]);
  const conflicts: MoodboardSourceConflict[] = [];
  const conflictedPersonPatchKeys = new Set<string>();

  for (const patch of patches) {
    if (patch.target !== "person" || !personFields.has(patch.field)) continue;
    const person = byId.get(patch.entityId);
    let currentValue: MoodboardEditValue | undefined;
    if (!person) currentValue = undefined;
    else if (patch.field === "removed") currentValue = false;
    else if (patch.field === "photoVisible") currentValue = Boolean(person.photoUrl);
    else currentValue = (person as unknown as Record<string, MoodboardEditValue>)[patch.field];
    if (!samePatchValue(currentValue, patch.sourceValue)) {
      conflicts.push({ patch, currentValue });
      conflictedPersonPatchKeys.add(patch.key);
    }
  }

  const safeIdentityPatches = patches.filter((patch) =>
    patch.target === "person"
    && ["name", "relationship", "side"].includes(patch.field)
    && !conflictedPersonPatchKeys.has(patch.key),
  );
  const sourceDocument = buildMoodboardDocument(
    applyFamilyIdentityCorrections(submission, safeIdentityPatches, ["global", "moodboard"]),
  );
  const sourcePages = new Map(sourceDocument.pages.map((page) => [page.id, page]));
  for (const patch of patches) {
    if (patch.target === "person") continue;
    let currentValue: MoodboardEditValue | undefined;
    if (patch.target === "page") {
      const page = sourcePages.get(patch.entityId);
      if (patch.field === "title") currentValue = page?.title;
      else if (patch.field === "subtitle") currentValue = page?.subtitle;
    } else if (patch.target === "image") {
      const image = patch.pageId
        ? sourcePages.get(patch.pageId)?.images.find((item) => item.id === patch.entityId)
        : undefined;
      if (patch.field === "visible") currentValue = image ? true : undefined;
      else if (patch.field === "label") currentValue = image?.label;
    } else if (patch.target === "order") {
      const page = sourcePages.get(patch.entityId);
      if (patch.field === "images") currentValue = page?.images.map((image) => image.id);
      else if (patch.field === "people") currentValue = page?.people.map((person) => person.id);
    }
    if (!samePatchValue(currentValue, patch.sourceValue)) conflicts.push({ patch, currentValue });
  }
  return conflicts;
}

export function getNonConflictingMoodboardPatches(
  submission: SubmissionRecord,
  patches: MoodboardEditPatch[],
): MoodboardEditPatch[] {
  const conflictKeys = new Set(
    findMoodboardSourceConflicts(submission, patches).map(({ patch }) => patch.key),
  );
  return patches.filter((patch) => !conflictKeys.has(patch.key));
}

function samePatchValue(a: MoodboardEditValue | undefined, b: MoodboardEditValue): boolean {
  return Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((value, index) => value === b[index])
    : a === b;
}

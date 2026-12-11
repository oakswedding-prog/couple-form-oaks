/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  FillMode,
  PartnerSlot,
  PhotoStatusTarget,
  PhotoStatusEntry,
  QuestionnaireAnswers,
} from "../types/questionnaire.ts";
import {
  MIN_DECOR_PHOTOS_PER_EVENT,
  MIN_REFERENCE_PHOTOS,
  MIN_VIP_PER_SIDE,
  MIN_WARDROBE_PHOTOS,
  REQUIRE_COUPLE_PHOTO,
  usesLatestRequirements,
  usesNewRequirements,
} from "../config/questionnaireRequirements.ts";
import {
  getPhotoCategoryLabel,
  getPhotoPreviewSrc,
  getPhotoStepNumber,
  getPhotoUploadEntry,
  isPendingPhotoToken,
  type PhotoUploadEntry,
} from "../lib/photoUploadManager.ts";
import { getGroupedQ10People } from "./familyPeople.ts";
import { getGroupedWardrobe, getWardrobeEventPhotos } from "./wardrobe.ts";
import { isPhaseTwoQuestionnaire } from "../config/questionnaireContent.ts";
import { mergeAllSplitDecorEvents, sanitizeDecorEvents } from "./decorEvents.ts";
import { isRequirementPhotoCountable, partnerName } from "./requirements.ts";

export type PhotoIssueType =
  | "failed"
  | "lost"
  | "uploading"
  | "missing_required";

export type PhotoIssueKind =
  | "couple_photo"
  | "q10_vip"
  | "q10_side_photo"
  | "q10_legacy_tree"
  | "q12_reference"
  | "q13_wardrobe"
  | "q13_legacy_outfit"
  | "q14_decor"
  | "q27_one_last_thing"
  | "saved_status_lost";

export interface PhotoIssueTarget extends PhotoStatusTarget {
  kind: PhotoIssueKind;
  photoValue?: string;
  savedStatusKey?: string;
}

export interface PhotoIssue {
  id: string;
  stepNumber: number;
  questionLabel: string;
  label: string;
  reason: string;
  reasonCode: string;
  type: PhotoIssueType;
  thumbnailUrl?: string;
  photoValue?: string;
  target: PhotoIssueTarget;
  owner: "shared" | PartnerSlot;
  blocksActivePartner: boolean;
  optional?: boolean;
  waitingForPartnerName?: string;
  canRetry: boolean;
  canReplace: boolean;
  canRemove: boolean;
}

export interface GetPhotoIssuesOptions {
  savedPhotoStatuses?: Record<string, PhotoStatusEntry> | null;
  entryLookup?: (tokenOrPath: string) => PhotoUploadEntry | undefined;
  previewLookup?: (tokenOrPath: string) => string | undefined;
}

export interface PhotoIssuesSummary {
  allIssues: PhotoIssue[];
  blockingIssues: PhotoIssue[];
  blockingFailedOrLost: PhotoIssue[];
  blockingUploading: PhotoIssue[];
  blockingMissingRequired: PhotoIssue[];
  partnerWaitingIssues: PhotoIssue[];
  optionalIssues: PhotoIssue[];
  blockingUploadedCount: number;
  blockingTotalTrackedCount: number;
  canSendNow: boolean;
  stepIssueCounts: Record<number, number>;
}

function isRenderablePreview(src: string | undefined): src is string {
  return Boolean(
    src &&
      (src.startsWith("blob:") ||
        src.startsWith("http://") ||
        src.startsWith("https://") ||
        src.startsWith("data:image/"))
  );
}

export function toPlainPhotoFailureReason(
  entry: Pick<PhotoUploadEntry, "error" | "errorCode"> | undefined
): string {
  const raw = (entry?.error || "").trim();
  const code = (entry?.errorCode || "").toLowerCase();
  if (raw) {
    if (
      /too big|too large|15\s*mb/i.test(raw) ||
      code === "photo/too-large"
    ) {
      return raw;
    }
    if (
      /file type|jpeg|png|webp|heic/i.test(raw) ||
      code === "photo/unsupported-type" ||
      code === "photo/heic-failed"
    ) {
      return raw;
    }
  }
  return "This photo didn't upload. Check your connection and try again.";
}

function isOwnerBlocking(
  owner: "shared" | PartnerSlot,
  mode: FillMode,
  activePartner: PartnerSlot
): boolean {
  if (mode !== "separate") return true;
  return owner === "shared" || owner === activePartner;
}

function isOptionalQ10TreeTarget(
  target: { kind?: string } | null | undefined
): boolean {
  return target?.kind === "q10_side_photo" || target?.kind === "q10_legacy_tree";
}

/**
 * Keep completed optional tree uploads, but remove unresolved tree-photo tokens
 * from the final-send snapshot so they cannot block required VIP photos.
 */
export function stripUnresolvedOptionalQ10TreePhotos(
  answers: QuestionnaireAnswers,
  entryLookup: (tokenOrPath: string) => PhotoUploadEntry | undefined =
    getPhotoUploadEntry
): QuestionnaireAnswers {
  const q10 = answers.q10_people;
  if (!q10) return answers;

  const keepOptionalPhoto = (
    value: string | undefined | null
  ): string | undefined => {
    const clean = value?.trim();
    if (!clean) return undefined;
    if (!isPendingPhotoToken(clean)) return clean;
    const entry = entryLookup(clean);
    return entry?.status === "uploaded" && entry.uploadedStoragePath
      ? clean
      : undefined;
  };

  const filterSide = (side: typeof q10.brideSide) => ({
    ...(side || { photos: [], notes: "" }),
    notes: side?.notes || "",
    photos: (side?.photos || []).flatMap((photo) => {
      const url = keepOptionalPhoto(photo.url);
      return url ? [{ ...photo, url }] : [];
    }),
  });

  return {
    ...answers,
    q10_people: {
      ...q10,
      treePhotoUrl: keepOptionalPhoto(q10.treePhotoUrl),
      brideSide: filterSide(q10.brideSide),
      groomSide: filterSide(q10.groomSide),
    },
  };
}

function getWaitingPartnerName(
  owner: "shared" | PartnerSlot,
  mode: FillMode,
  activePartner: PartnerSlot,
  answers: QuestionnaireAnswers
): string | undefined {
  if (mode !== "separate") return undefined;
  if (owner === "shared" || owner === activePartner) return undefined;
  return partnerName(answers, owner);
}

function categoryOwnerInSeparate(category: string): "shared" | PartnerSlot {
  const lower = (category || "").toLowerCase();
  if (lower.startsWith("bride_") || lower.includes("partnera")) return "partnerA";
  if (lower.startsWith("groom_") || lower.includes("partnerb")) return "partnerB";
  return "shared";
}

function savedStatusKindFromCategory(category: string): PhotoIssueKind {
  const lower = (category || "").toLowerCase();
  if (lower.includes("couple")) return "couple_photo";
  if (lower.includes("vip")) return "q10_vip";
  if (lower.includes("tree")) return "q10_legacy_tree";
  if (lower.includes("family")) return "q10_side_photo";
  if (lower.includes("reference")) return "q12_reference";
  if (lower.includes("outfit") || lower.includes("wardrobe")) return "q13_wardrobe";
  if (lower.includes("decor")) return "q14_decor";
  if (lower.includes("last")) return "q27_one_last_thing";
  return "saved_status_lost";
}

export function getPhotoValueAtTarget(
  answers: QuestionnaireAnswers,
  target: PhotoStatusTarget
): string | undefined {
  switch (target.kind) {
    case "couple_photo":
      return answers.couplePhotoUrl;
    case "q10_vip":
      return answers.q10_people?.familyMembers?.find(
        (member) => member.id === target.memberId
      )?.photoUrl;
    case "q10_side_photo": {
      const sideKey = target.side === "groom" ? "groomSide" : "brideSide";
      const photos = answers.q10_people?.[sideKey]?.photos || [];
      return (
        (target.photoId
          ? photos.find((photo) => photo.id === target.photoId)?.url
          : undefined) ??
        (target.photoIndex === undefined ? undefined : photos[target.photoIndex]?.url)
      );
    }
    case "q10_legacy_tree":
      return answers.q10_people?.treePhotoUrl;
    case "q12_reference":
      return target.photoIndex === undefined
        ? undefined
        : answers.q12_references?.images?.[target.photoIndex];
    case "q13_wardrobe": {
      const sideKey = target.side === "groom" ? "groom" : "bride";
      const photos = getGroupedWardrobe(answers)[sideKey].photos;
      return target.photoIndex === undefined ? undefined : photos[target.photoIndex];
    }
    case "q13_legacy_outfit":
      return target.photoIndex === undefined
        ? undefined
        : answers.weddingOutfits?.images?.[target.photoIndex];
    case "q14_decor": {
      if (target.eventId && target.photoId) {
        const fromMap =
          answers.decorEventsMap?.[target.eventId]?.imagesById?.[target.photoId];
        if (fromMap) return fromMap;
      }
      if (!target.eventId) {
        return target.photoIndex === undefined
          ? undefined
          : answers.decorMoodBoard?.images?.[target.photoIndex];
      }
      const event = sanitizeDecorEvents(
        answers.decorEvents,
        answers.decorMoodBoard
      ).find((item) => item.id === target.eventId);
      return target.photoIndex === undefined
        ? undefined
        : event?.images?.[target.photoIndex];
    }
    case "q27_one_last_thing": {
      if (target.partnerSlot) {
        const images =
          answers.partnerAnswers?.[target.partnerSlot]?.q23_oneLastThing?.images;
        return target.photoIndex === undefined ? undefined : images?.[target.photoIndex];
      }
      return target.photoIndex === undefined
        ? undefined
        : answers.q23_oneLastThing?.images?.[target.photoIndex];
    }
    default:
      return undefined;
  }
}

function inferLegacySavedStatusTarget(
  answers: QuestionnaireAnswers,
  category: string,
  key: string,
  reserved: Set<string>
): PhotoIssueTarget {
  const lower = (category || "").toLowerCase();
  const kind = savedStatusKindFromCategory(category);
  const side = lower.includes("groom") ? "groom" : lower.includes("bride") ? "bride" : undefined;
  const stepNumber = getPhotoStepNumber(category);
  const statusSlug = key.replace(/[^a-zA-Z0-9_-]/g, "_");

  if (kind === "q10_vip") {
    const members = answers.q10_people?.familyMembers || [];
    const candidates = members.filter(
      (member) => (!side || member.side === side) && !member.photoUrl
    );
    const member = candidates.find((candidate) => !reserved.has(`q10_vip:${candidate.id}`));
    if (member) {
      reserved.add(`q10_vip:${member.id}`);
      return { stepNumber, kind, side, memberId: member.id };
    }
  }

  if (kind === "q10_side_photo") {
    const resolvedSide = side || "bride";
    const photos =
      answers.q10_people?.[resolvedSide === "groom" ? "groomSide" : "brideSide"]
        ?.photos || [];
    let photoIndex = photos.length;
    while (reserved.has(`q10_side_photo:${resolvedSide}:${photoIndex}`)) {
      photoIndex += 1;
    }
    reserved.add(`q10_side_photo:${resolvedSide}:${photoIndex}`);
    return {
      stepNumber,
      kind,
      side: resolvedSide,
      photoId: `recovered_${statusSlug}`,
      photoIndex,
    };
  }

  if (kind === "q12_reference") {
    const photos = answers.q12_references?.images || [];
    let photoIndex = photos.length;
    while (reserved.has(`q12_reference:${photoIndex}`)) photoIndex += 1;
    reserved.add(`q12_reference:${photoIndex}`);
    return { stepNumber, kind, photoIndex };
  }

  if (kind === "q13_wardrobe") {
    const resolvedSide = side || "bride";
    const photos = getGroupedWardrobe(answers)[
      resolvedSide === "groom" ? "groom" : "bride"
    ].photos;
    let photoIndex = photos.length;
    while (reserved.has(`q13_wardrobe:${resolvedSide}:${photoIndex}`)) {
      photoIndex += 1;
    }
    reserved.add(`q13_wardrobe:${resolvedSide}:${photoIndex}`);
    return { stepNumber, kind, side: resolvedSide, photoIndex };
  }

  if (kind === "q14_decor") {
    const allEvents = sanitizeDecorEvents(
      answers.decorEvents,
      answers.decorMoodBoard
    );
    const events = usesLatestRequirements(answers)
      ? allEvents
      : allEvents.filter((event) => event.id === "wedding" || event.isLocked);
    const event = events.find((candidate) => {
      const existing = (candidate.images || []).filter((photo) =>
        isRequirementPhotoCountable(
          photo,
          (value) => getPhotoUploadEntry(value)?.status
        )
      ).length;
      const assigned = [...reserved].filter((entry) =>
        entry.startsWith(`q14_decor:${candidate.id}:`)
      ).length;
      return existing + assigned < MIN_DECOR_PHOTOS_PER_EVENT;
    });
    if (event) {
      const assigned = [...reserved].filter((entry) =>
        entry.startsWith(`q14_decor:${event.id}:`)
      ).length;
      const photoIndex = (event.images || []).length + assigned;
      reserved.add(`q14_decor:${event.id}:${photoIndex}`);
      return { stepNumber, kind, eventId: event.id, photoIndex };
    }
    return {
      stepNumber,
      kind,
      photoIndex: answers.decorMoodBoard?.images?.length || 0,
    };
  }

  if (kind === "q13_legacy_outfit") {
    const photos = answers.weddingOutfits?.images || [];
    let photoIndex = photos.length;
    while (reserved.has(`q13_legacy_outfit:${photoIndex}`)) photoIndex += 1;
    reserved.add(`q13_legacy_outfit:${photoIndex}`);
    return { stepNumber, kind, photoIndex };
  }

  if (kind === "q27_one_last_thing") {
    const photos = answers.q23_oneLastThing?.images || [];
    let photoIndex = photos.length;
    while (reserved.has(`q27_one_last_thing:${photoIndex}`)) photoIndex += 1;
    reserved.add(`q27_one_last_thing:${photoIndex}`);
    return { stepNumber, kind, photoIndex };
  }

  if (kind === "couple_photo") return { stepNumber, kind };
  if (kind === "q10_legacy_tree") return { stepNumber, kind };
  return { stepNumber, kind: "saved_status_lost" };
}

export function enrichLegacyPhotoStatusTargets(
  answers: QuestionnaireAnswers,
  statuses: Record<string, PhotoStatusEntry> | null | undefined
): Record<string, PhotoStatusEntry> | null {
  if (!statuses) return null;
  const reserved = new Set<string>();
  return Object.fromEntries(
    Object.entries(statuses).map(([key, status]) => {
      if (!status || status.target || status.status === "uploaded") {
        return [key, status];
      }
      const target = inferLegacySavedStatusTarget(
        answers,
        status.category || "photo",
        key,
        reserved
      );
      return [key, { ...status, target }];
    })
  );
}

/**
 * Single source of truth for photo health across ReviewScreen, Send buttons,
 * Separate mode ("I'm done with my part" / "Send now anyway"), and createSubmission.
 *
 * Scans EVERY photo location in `answers` (without double-counting legacy mirrors)
 * plus persisted `savedPhotoStatuses`, classifying issues as:
 * - "failed": upload error in photoUploadManager
 * - "lost": pending_photo token no longer in memory/IndexedDB, or failed/pending in savedPhotoStatuses
 * - "uploading": currently preparing, queued, or uploading
 * - "missing_required": required photo minimum not yet met (Q1, Q10, Q12, Q13, Q14)
 */
export function getPhotoIssues(
  answers: QuestionnaireAnswers,
  mode: FillMode = "together",
  activePartner: PartnerSlot = "partnerA",
  options?: GetPhotoIssuesOptions
): PhotoIssue[] {
  const lookupEntry = options?.entryLookup ?? getPhotoUploadEntry;
  const lookupPreview = options?.previewLookup ?? getPhotoPreviewSrc;
  const savedPhotoStatuses = options?.savedPhotoStatuses ?? null;

  const issues: PhotoIssue[] = [];
  const seenPhotoValues = new Set<string>();
  const statusLookup = (photo: string) => lookupEntry(photo)?.status;

  const inspectPhoto = (params: {
    id: string;
    value: string | undefined | null;
    stepNumber: number;
    questionLabel: string;
    label: string;
    owner: "shared" | PartnerSlot;
    target: PhotoIssueTarget;
    optional?: boolean;
  }) => {
    const clean = params.value?.trim();
    if (!clean) return;
    if (seenPhotoValues.has(clean)) return;
    seenPhotoValues.add(clean);

    const entry = lookupEntry(clean);
    const previewCandidate = lookupPreview(clean);
    const thumbnailUrl = isRenderablePreview(previewCandidate)
      ? previewCandidate
      : undefined;
    const canManage = isOwnerBlocking(params.owner, mode, activePartner);
    const blocks = params.optional ? false : canManage;
    const waitingFor = getWaitingPartnerName(
      params.owner,
      mode,
      activePartner,
      answers
    );

    if (entry?.status === "error") {
      issues.push({
        id: params.id,
        stepNumber: params.stepNumber,
        questionLabel: params.questionLabel,
        label: params.label,
        reason: toPlainPhotoFailureReason(entry),
        reasonCode: entry.errorCode || "photo/upload-failed",
        type: "failed",
        thumbnailUrl,
        photoValue: clean,
        target: { ...params.target, photoValue: clean },
        owner: params.owner,
        blocksActivePartner: blocks,
        ...(params.optional ? { optional: true } : {}),
        waitingForPartnerName: waitingFor,
        canRetry: canManage,
        canReplace: canManage,
        canRemove: canManage,
      });
      return;
    }

    if (entry?.status === "uploading") {
      issues.push({
        id: params.id,
        stepNumber: params.stepNumber,
        questionLabel: params.questionLabel,
        label: params.label,
        reason: "Still uploading...",
        reasonCode: "photo/still-uploading",
        type: "uploading",
        thumbnailUrl,
        photoValue: clean,
        target: { ...params.target, photoValue: clean },
        owner: params.owner,
        blocksActivePartner: blocks,
        ...(params.optional ? { optional: true } : {}),
        waitingForPartnerName: waitingFor,
        canRetry: false,
        canReplace: false,
        canRemove: false,
      });
      return;
    }

    if (isPendingPhotoToken(clean) && !entry) {
      issues.push({
        id: params.id,
        stepNumber: params.stepNumber,
        questionLabel: params.questionLabel,
        label: params.label,
        reason: "This photo is no longer available on this device. Add it again to continue.",
        reasonCode: "photo/lost-on-refresh",
        type: "lost",
        thumbnailUrl,
        photoValue: clean,
        target: { ...params.target, photoValue: clean },
        owner: params.owner,
        blocksActivePartner: blocks,
        ...(params.optional ? { optional: true } : {}),
        waitingForPartnerName: waitingFor,
        canRetry: false,
        canReplace: blocks,
        canRemove: blocks,
      });
    }
  };

  // 1. Q1 — Couple photo (shared)
  if (answers.couplePhotoUrl) {
    inspectPhoto({
      id: "q1_couple_photo",
      value: answers.couplePhotoUrl,
      stepNumber: 1,
      questionLabel: "Q1 · Couple Photo",
      label: "Couple photo",
      owner: "shared",
      target: { stepNumber: 1, kind: "couple_photo" },
    });
  }

  // 2. Q10 — Important people (VIPs), side family tree photos, legacy treePhotoUrl
  const groupedQ10 = getGroupedQ10People(answers.q10_people);
  const p1Label = partnerName(answers, "partnerA");
  const p2Label = partnerName(answers, "partnerB");

  const inspectVipList = (
    members: typeof groupedQ10.bride.members,
    side: "bride" | "groom",
    owner: "shared" | PartnerSlot
  ) => {
    members.forEach((m) => {
      if (!m.photoUrl) return;
      const rolePart = m.relationship?.trim() ? ` (${m.relationship.trim()})` : "";
      const namePart = m.name?.trim() || "Important person";
      inspectPhoto({
        id: `q10_vip_${m.id}`,
        value: m.photoUrl,
        stepNumber: 10,
        questionLabel: "Q10 · Important People",
        label: `Family: ${namePart}${rolePart}`,
        owner,
        target: {
          stepNumber: 10,
          kind: "q10_vip",
          side,
          memberId: m.id,
        },
      });
    });
  };

  inspectVipList(groupedQ10.bride.members, "bride", "partnerA");
  inspectVipList(groupedQ10.groom.members, "groom", "partnerB");
  inspectVipList(groupedQ10.sharedMembers, "bride", "shared");

  groupedQ10.bride.photos.forEach((photo, idx) => {
    inspectPhoto({
      id: `q10_bride_tree_${photo.id}`,
      value: photo.url,
      stepNumber: 10,
      questionLabel: "Q10 · Important People",
      label: photo.caption?.trim()
        ? `Family (${p1Label}): ${photo.caption.trim()}`
        : `Family (${p1Label}) — Photo ${idx + 1}`,
      owner: "partnerA",
      target: {
        stepNumber: 10,
        kind: "q10_side_photo",
        side: "bride",
        photoId: photo.id,
        photoIndex: idx,
      },
      optional: true,
    });
  });

  groupedQ10.groom.photos.forEach((photo, idx) => {
    inspectPhoto({
      id: `q10_groom_tree_${photo.id}`,
      value: photo.url,
      stepNumber: 10,
      questionLabel: "Q10 · Important People",
      label: photo.caption?.trim()
        ? `Family (${p2Label}): ${photo.caption.trim()}`
        : `Family (${p2Label}) — Photo ${idx + 1}`,
      owner: "partnerB",
      target: {
        stepNumber: 10,
        kind: "q10_side_photo",
        side: "groom",
        photoId: photo.id,
        photoIndex: idx,
      },
      optional: true,
    });
  });

  if (groupedQ10.legacyTreePhotoUrl) {
    inspectPhoto({
      id: "q10_legacy_tree",
      value: groupedQ10.legacyTreePhotoUrl,
      stepNumber: 10,
      questionLabel: "Q10 · Important People",
      label: "Family tree photo",
      owner: "shared",
      target: { stepNumber: 10, kind: "q10_legacy_tree" },
      optional: true,
    });
  }

  // 3. Q12 — Visual references (shared)
  (answers.q12_references?.images || []).forEach((img, idx) => {
    inspectPhoto({
      id: `q12_ref_${idx}`,
      value: img,
      stepNumber: 12,
      questionLabel: "Q12 · Visual References",
      label: `References — Photo ${idx + 1}`,
      owner: "shared",
      target: { stepNumber: 12, kind: "q12_reference", photoIndex: idx },
    });
  });

  // 4. Q13 — Wardrobe (both partners + legacy weddingOutfits without double counting)
  const groupedWardrobe = getGroupedWardrobe(answers);
  groupedWardrobe.bride.photos.forEach((img, idx) => {
    inspectPhoto({
      id: `q13_bride_${idx}`,
      value: img,
      stepNumber: 13,
      questionLabel: "Q13 · Wedding Outfits",
      label: `Wardrobe (${p1Label}) — Photo ${idx + 1}`,
      owner: "partnerA",
      target: {
        stepNumber: 13,
        kind: "q13_wardrobe",
        side: "bride",
        photoIndex: idx,
      },
    });
  });

  groupedWardrobe.groom.photos.forEach((img, idx) => {
    inspectPhoto({
      id: `q13_groom_${idx}`,
      value: img,
      stepNumber: 13,
      questionLabel: "Q13 · Wedding Outfits",
      label: `Wardrobe (${p2Label}) — Photo ${idx + 1}`,
      owner: "partnerB",
      target: {
        stepNumber: 13,
        kind: "q13_wardrobe",
        side: "groom",
        photoIndex: idx,
      },
    });
  });

  // Legacy weddingOutfits.images (only if not already mirrored in wardrobe.bride/groom)
  (answers.weddingOutfits?.images || []).forEach((img, idx) => {
    inspectPhoto({
      id: `q13_legacy_${idx}`,
      value: img,
      stepNumber: 13,
      questionLabel: "Q13 · Wedding Outfits",
      label: `Wedding outfits — Photo ${idx + 1}`,
      owner: "shared",
      target: {
        stepNumber: 13,
        kind: "q13_legacy_outfit",
        photoIndex: idx,
      },
    });
  });

  // 5. Q14 — Decor events (sanitized so legacy decorMoodBoard mirror is never double-counted)
  const rawDecorEvents = sanitizeDecorEvents(
    answers.decorEvents,
    answers.decorMoodBoard
  );
  const decorEvents = usesLatestRequirements(answers)
    ? mergeAllSplitDecorEvents(rawDecorEvents)
    : rawDecorEvents;

  decorEvents.forEach((ev) => {
    const evOwner: "shared" | PartnerSlot =
      !usesLatestRequirements(answers) && ev.splitSide ? ev.splitSide : "shared";
    (ev.images || []).forEach((img, idx) => {
      inspectPhoto({
        id: `q14_decor_${ev.id}_${idx}`,
        value: img,
        stepNumber: 14,
        questionLabel: "Q14 · Decor Mood Board",
        label: `Decor (${ev.name || "Event"}) — Photo ${idx + 1}`,
        owner: evOwner,
        target: {
          stepNumber: 14,
          kind: "q14_decor",
          eventId: ev.id,
          photoIndex: idx,
        },
      });
    });
  });

  // 6. Q27 — One Last Thing (partnerA overlay, partnerB overlay, and top-level without double counting)
  const paLastImages = answers.partnerAnswers?.partnerA?.q23_oneLastThing?.images || [];
  const pbLastImages = answers.partnerAnswers?.partnerB?.q23_oneLastThing?.images || [];
  const topLastImages = answers.q23_oneLastThing?.images || [];

  paLastImages.forEach((img, idx) => {
    inspectPhoto({
      id: `q27_pa_${idx}`,
      value: img,
      stepNumber: 27,
      questionLabel: "Q27 · One Last Thing",
      label: `One Last Thing (${p1Label}) — Photo ${idx + 1}`,
      owner: "partnerA",
      target: {
        stepNumber: 27,
        kind: "q27_one_last_thing",
        partnerSlot: "partnerA",
        photoIndex: idx,
      },
    });
  });

  pbLastImages.forEach((img, idx) => {
    inspectPhoto({
      id: `q27_pb_${idx}`,
      value: img,
      stepNumber: 27,
      questionLabel: "Q27 · One Last Thing",
      label: `One Last Thing (${p2Label}) — Photo ${idx + 1}`,
      owner: "partnerB",
      target: {
        stepNumber: 27,
        kind: "q27_one_last_thing",
        partnerSlot: "partnerB",
        photoIndex: idx,
      },
    });
  });

  topLastImages.forEach((img, idx) => {
    inspectPhoto({
      id: `q27_shared_${idx}`,
      value: img,
      stepNumber: 27,
      questionLabel: "Q27 · One Last Thing",
      label: `One Last Thing — Photo ${idx + 1}`,
      owner: "shared",
      target: {
        stepNumber: 27,
        kind: "q27_one_last_thing",
        photoIndex: idx,
      },
    });
  });

  // 7. Persisted savedPhotoStatuses (catches failed/pending slots stripped on an earlier save/refresh)
  if (savedPhotoStatuses) {
    const reservedLegacyTargets = new Set<string>();
    Object.entries(savedPhotoStatuses).forEach(([key, ps]) => {
      if (!ps || ps.status === "uploaded") return;
      if (ps.storagePath && seenPhotoValues.has(ps.storagePath)) return;
      if (seenPhotoValues.has(key) || seenPhotoValues.has(ps.id)) return;
      const liveEntry = lookupEntry(ps.id || key);
      if (liveEntry && liveEntry.status === "uploaded") return;

      const target = ps.target
        ? ({ ...ps.target } as PhotoIssueTarget)
        : inferLegacySavedStatusTarget(
            answers,
            ps.category || "photo",
            key,
            reservedLegacyTargets
          );
      const currentPhotoValue = getPhotoValueAtTarget(answers, target);
      const statusId = ps.id || key;
      if (currentPhotoValue && currentPhotoValue !== statusId && currentPhotoValue !== key) {
        return;
      }

      const stepNum = target.stepNumber || getPhotoStepNumber(ps.category || "photo");
      const owner = categoryOwnerInSeparate(ps.category || "");
      const canManage = isOwnerBlocking(owner, mode, activePartner);
      const optional = isOptionalQ10TreeTarget(target);
      const blocks = optional ? false : canManage;
      const waitingFor = getWaitingPartnerName(owner, mode, activePartner, answers);

      issues.push({
        id: `saved_${key}`,
        stepNumber: stepNum,
        questionLabel: `Q${stepNum} · ${getPhotoCategoryLabel(ps.category || "photo")}`,
        label: ps.label || getPhotoCategoryLabel(ps.category || "photo"),
        reason:
          ps.errorReason ||
          (ps.status === "failed"
            ? "This photo didn't upload. Check your connection and try again."
            : "This photo is no longer available on this device. Add it again to continue."),
        reasonCode: ps.errorCode || "photo/lost-on-refresh",
        type: ps.status === "failed" ? "failed" : "lost",
        photoValue: statusId,
        target: {
          ...target,
          photoValue: statusId,
          savedStatusKey: key,
        },
        owner,
        blocksActivePartner: blocks,
        ...(optional ? { optional: true } : {}),
        waitingForPartnerName: waitingFor,
        canRetry: Boolean(liveEntry && liveEntry.status === "error"),
        canReplace: canManage,
        canRemove: canManage,
      });
    });
  }

  // 8. Required photo minimums (for drafts using new requirements)
  if (usesNewRequirements(answers)) {
    const addMissingRequired = (params: {
      id: string;
      stepNumber: number;
      questionLabel: string;
      label: string;
      missingCount: number;
      unitOne?: string;
      unitMany?: string;
      owner: "shared" | PartnerSlot;
      target: PhotoIssueTarget;
    }) => {
      if (params.missingCount <= 0) return;
      const blocks = isOwnerBlocking(params.owner, mode, activePartner);
      const waitingFor = getWaitingPartnerName(
        params.owner,
        mode,
        activePartner,
        answers
      );
      const one = params.unitOne || "photo";
      const many = params.unitMany || "photos";
      const reason =
        params.missingCount === 1
          ? `Please add 1 more ${one} here.`
          : `Please add ${params.missingCount} more ${many} here.`;
      issues.push({
        id: params.id,
        stepNumber: params.stepNumber,
        questionLabel: params.questionLabel,
        label: params.label,
        reason,
        reasonCode: "photo/missing-required",
        type: "missing_required",
        target: params.target,
        owner: params.owner,
        blocksActivePartner: blocks,
        waitingForPartnerName: waitingFor,
        canRetry: false,
        canReplace: false,
        canRemove: false,
      });
    };

    // Q1 couple photo minimum
    if (REQUIRE_COUPLE_PHOTO) {
      const hasUsableCouplePhoto = isRequirementPhotoCountable(
        answers.couplePhotoUrl,
        statusLookup
      );
      if (!hasUsableCouplePhoto) {
        addMissingRequired({
          id: "req_q1_couple_photo",
          stepNumber: 1,
          questionLabel: "Q1 · Couple Photo",
          label: "Couple photo",
          missingCount: 1,
          owner: "shared",
          target: { stepNumber: 1, kind: "couple_photo" },
        });
      }
    }

    // Q10 VIP minimum (5 people with usable photos per side)
    const countUsableVips = (members: typeof groupedQ10.bride.members) =>
      members.filter(
        (m) =>
          Boolean(m.name?.trim()) &&
          Boolean(m.relationship?.trim()) &&
          isRequirementPhotoCountable(m.photoUrl, statusLookup)
      ).length;

    const brideVipMissing = Math.max(
      0,
      MIN_VIP_PER_SIDE - countUsableVips(groupedQ10.bride.members)
    );
    if (brideVipMissing > 0) {
      addMissingRequired({
        id: "req_q10_bride_vip",
        stepNumber: 10,
        questionLabel: "Q10 · Important People",
        label: `Family (${p1Label}'s side)`,
        missingCount: brideVipMissing,
        unitOne: "person with a photo",
        unitMany: "people with photos",
        owner: "partnerA",
        target: { stepNumber: 10, kind: "q10_vip", side: "bride" },
      });
    }

    const groomVipMissing = Math.max(
      0,
      MIN_VIP_PER_SIDE - countUsableVips(groupedQ10.groom.members)
    );
    if (groomVipMissing > 0) {
      addMissingRequired({
        id: "req_q10_groom_vip",
        stepNumber: 10,
        questionLabel: "Q10 · Important People",
        label: `Family (${p2Label}'s side)`,
        missingCount: groomVipMissing,
        unitOne: "person with a photo",
        unitMany: "people with photos",
        owner: "partnerB",
        target: { stepNumber: 10, kind: "q10_vip", side: "groom" },
      });
    }

    // Q12 Reference photos minimum (3 photos)
    const usableRefPhotos = (answers.q12_references?.images || []).filter((p) =>
      isRequirementPhotoCountable(p, statusLookup)
    ).length;
    if (usableRefPhotos < MIN_REFERENCE_PHOTOS) {
      addMissingRequired({
        id: "req_q12_references",
        stepNumber: 12,
        questionLabel: "Q12 · Visual References",
        label: "Visual references",
        missingCount: MIN_REFERENCE_PHOTOS - usableRefPhotos,
        owner: "shared",
        target: { stepNumber: 12, kind: "q12_reference" },
      });
    }

    if (isPhaseTwoQuestionnaire(answers)) {
      for (const [side, owner, name] of [
        ["bride", "partnerA", p1Label],
        ["groom", "partnerB", p2Label],
      ] as const) {
        const events = answers.wardrobeEvents?.length
          ? answers.wardrobeEvents
          : [{ id: "missing_event", name: "Add an event" }];
        for (const event of events) {
          const hasPhoto = getWardrobeEventPhotos(groupedWardrobe[side], event.name)
            .some((photo) => isRequirementPhotoCountable(photo, statusLookup));
          if (!hasPhoto) addMissingRequired({
            id: `req_q13_${side}_${event.id}`,
            stepNumber: 13,
            questionLabel: "Q10 · Wedding Outfits",
            label: `Wardrobe (${name}) — ${event.name}`,
            missingCount: 1,
            owner,
            target: { stepNumber: 13, kind: "q13_wardrobe", side },
          });
        }
      }
    } else {
    // Older questionnaires retain their three-photo minimum per side.
    const usableBrideWardrobe = groupedWardrobe.bride.photos.filter((p) =>
      isRequirementPhotoCountable(p, statusLookup)
    ).length;
    if (usableBrideWardrobe < MIN_WARDROBE_PHOTOS) {
      addMissingRequired({
        id: "req_q13_bride",
        stepNumber: 13,
        questionLabel: "Q13 · Wedding Outfits",
        label: `Wardrobe (${p1Label})`,
        missingCount: MIN_WARDROBE_PHOTOS - usableBrideWardrobe,
        owner: "partnerA",
        target: { stepNumber: 13, kind: "q13_wardrobe", side: "bride" },
      });
    }

    const usableGroomWardrobe = groupedWardrobe.groom.photos.filter((p) =>
      isRequirementPhotoCountable(p, statusLookup)
    ).length;
    if (usableGroomWardrobe < MIN_WARDROBE_PHOTOS) {
      addMissingRequired({
        id: "req_q13_groom",
        stepNumber: 13,
        questionLabel: "Q13 · Wedding Outfits",
        label: `Wardrobe (${p2Label})`,
        missingCount: MIN_WARDROBE_PHOTOS - usableGroomWardrobe,
        owner: "partnerB",
        target: { stepNumber: 13, kind: "q13_wardrobe", side: "groom" },
      });
    }

    }

    // Q14 Decor photos minimum (3 per active event in v3; Wedding only in v2)
    const requiredDecorEvents = usesLatestRequirements(answers)
      ? decorEvents
      : decorEvents.filter((ev) => ev.id === "wedding" || ev.isLocked);

    requiredDecorEvents.forEach((ev) => {
      const usableEventPhotos = (ev.images || []).filter((p) =>
        isRequirementPhotoCountable(p, statusLookup)
      ).length;
      if (usableEventPhotos < MIN_DECOR_PHOTOS_PER_EVENT) {
        addMissingRequired({
          id: `req_q14_decor_${ev.id}`,
          stepNumber: 14,
          questionLabel: "Q14 · Decor Mood Board",
          label: `Decor (${ev.name || "Event"})`,
          missingCount: MIN_DECOR_PHOTOS_PER_EVENT - usableEventPhotos,
          owner: "shared",
          target: { stepNumber: 14, kind: "q14_decor", eventId: ev.id },
        });
      }
    });
  }

  return issues;
}

export function summarizePhotoIssues(
  issues: PhotoIssue[],
  answers?: QuestionnaireAnswers,
  options?: Pick<GetPhotoIssuesOptions, "entryLookup">
): PhotoIssuesSummary {
  const blockingIssues = issues.filter((i) => i.blocksActivePartner);
  const optionalIssues = issues.filter((i) => i.optional);
  const partnerWaitingIssues = issues.filter(
    (i) => !i.blocksActivePartner && !i.optional
  );
  const blockingFailedOrLost = blockingIssues.filter(
    (i) => i.type === "failed" || i.type === "lost"
  );
  const blockingUploading = blockingIssues.filter((i) => i.type === "uploading");
  const blockingMissingRequired = blockingIssues.filter(
    (i) => i.type === "missing_required"
  );

  const stepIssueCounts: Record<number, number> = {};
  for (const issue of blockingIssues) {
    stepIssueCounts[issue.stepNumber] =
      (stepIssueCounts[issue.stepNumber] || 0) + 1;
  }

  // Count uploaded vs total photos for the "Uploading photos: X of Y" progress copy
  let blockingUploadedCount = 0;
  let blockingTotalTrackedCount = blockingUploading.length + blockingFailedOrLost.length;

  if (answers) {
    const lookupEntry = options?.entryLookup ?? getPhotoUploadEntry;
    const seen = new Set<string>();
    const countIfUploaded = (val: string | undefined) => {
      const clean = val?.trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      const entry = lookupEntry(clean);
      if (entry) {
        if (entry.status === "uploaded") {
          blockingUploadedCount += 1;
        }
      } else if (!isPendingPhotoToken(clean)) {
        blockingUploadedCount += 1;
      }
    };

    countIfUploaded(answers.couplePhotoUrl);
    const groupedQ10 = getGroupedQ10People(answers.q10_people);
    groupedQ10.bride.members.forEach((m) => countIfUploaded(m.photoUrl));
    groupedQ10.groom.members.forEach((m) => countIfUploaded(m.photoUrl));
    groupedQ10.sharedMembers.forEach((m) => countIfUploaded(m.photoUrl));
    groupedQ10.bride.photos.forEach((p) => countIfUploaded(p.url));
    groupedQ10.groom.photos.forEach((p) => countIfUploaded(p.url));
    countIfUploaded(groupedQ10.legacyTreePhotoUrl);
    (answers.q12_references?.images || []).forEach(countIfUploaded);
    const groupedWardrobe = getGroupedWardrobe(answers);
    groupedWardrobe.bride.photos.forEach(countIfUploaded);
    groupedWardrobe.groom.photos.forEach(countIfUploaded);
    (answers.weddingOutfits?.images || []).forEach(countIfUploaded);
    sanitizeDecorEvents(answers.decorEvents, answers.decorMoodBoard).forEach((ev) =>
      (ev.images || []).forEach(countIfUploaded)
    );
    (answers.partnerAnswers?.partnerA?.q23_oneLastThing?.images || []).forEach(
      countIfUploaded
    );
    (answers.partnerAnswers?.partnerB?.q23_oneLastThing?.images || []).forEach(
      countIfUploaded
    );
    (answers.q23_oneLastThing?.images || []).forEach(countIfUploaded);

    blockingTotalTrackedCount =
      blockingUploadedCount + blockingUploading.length + blockingFailedOrLost.length;
  }

  return {
    allIssues: issues,
    blockingIssues,
    blockingFailedOrLost,
    blockingUploading,
    blockingMissingRequired,
    partnerWaitingIssues,
    optionalIssues,
    blockingUploadedCount,
    blockingTotalTrackedCount,
    canSendNow: blockingIssues.length === 0,
    stepIssueCounts,
  };
}

/**
 * Pure helper: removes a specific failed/lost photo slot from `answers` without losing any other data.
 */
export function removePhotoForIssue(
  answers: QuestionnaireAnswers,
  issue: PhotoIssue
): QuestionnaireAnswers {
  const { target } = issue;
  const val = target.photoValue || issue.photoValue;

  switch (target.kind) {
    case "couple_photo":
      return { ...answers, couplePhotoUrl: undefined };

    case "q10_vip":
      if (!target.memberId) return answers;
      return {
        ...answers,
        q10_people: {
          ...answers.q10_people,
          familyMembers: (answers.q10_people?.familyMembers || []).map((m) =>
            m.id === target.memberId ? { ...m, photoUrl: undefined } : m
          ),
        },
      };

    case "q10_side_photo": {
      const sideKey = target.side === "groom" ? "groomSide" : "brideSide";
      const existing = answers.q10_people?.[sideKey] || { photos: [], notes: "" };
      return {
        ...answers,
        q10_people: {
          ...answers.q10_people,
          [sideKey]: {
            ...existing,
            photos: existing.photos.filter((p) =>
              target.photoId ? p.id !== target.photoId : p.url !== val
            ),
          },
        },
      };
    }

    case "q10_legacy_tree":
      return {
        ...answers,
        q10_people: { ...answers.q10_people, treePhotoUrl: undefined },
      };

    case "q12_reference":
      return {
        ...answers,
        q12_references: {
          ...answers.q12_references,
          images: (answers.q12_references?.images || []).filter((img, idx) =>
            val ? img !== val : idx !== target.photoIndex
          ),
        },
      };

    case "q13_wardrobe": {
      const sideKey = target.side === "groom" ? "groom" : "bride";
      const grouped = getGroupedWardrobe(answers);
      const currentSide = grouped[sideKey];
      const removeIdx = val
        ? currentSide.photos.indexOf(val)
        : target.photoIndex ?? -1;
      const nextPhotos = currentSide.photos.filter((_, i) => i !== removeIdx);
      const nextEvents = currentSide.photoEvents
        ? currentSide.photoEvents.filter((_, i) => i !== removeIdx)
        : undefined;
      return {
        ...answers,
        wardrobe: {
          bride: grouped.bride,
          groom: grouped.groom,
          [sideKey]: {
            ...currentSide,
            photos: nextPhotos,
            ...(nextEvents ? { photoEvents: nextEvents } : {}),
          },
        },
      };
    }

    case "q13_legacy_outfit":
      return {
        ...answers,
        weddingOutfits: answers.weddingOutfits
          ? {
              ...answers.weddingOutfits,
              images: (answers.weddingOutfits.images || []).filter((img, idx) =>
                val ? img !== val : idx !== target.photoIndex
              ),
            }
          : answers.weddingOutfits,
      };

    case "q14_decor": {
      const events = sanitizeDecorEvents(
        answers.decorEvents,
        answers.decorMoodBoard
      );
      const nextEvents = events.map((ev) => {
        if (target.eventId && ev.id !== target.eventId) return ev;
        return {
          ...ev,
          images: (ev.images || []).filter((img, idx) =>
            val ? img !== val : idx !== target.photoIndex
          ),
        };
      });
      return {
        ...answers,
        decorEvents: nextEvents,
      };
    }

    case "q27_one_last_thing": {
      if (target.partnerSlot) {
        const slot = target.partnerSlot;
        const current = answers.partnerAnswers?.[slot]?.q23_oneLastThing || {
          notes: "",
          images: [],
        };
        const nextImages = (current.images || []).filter((img, idx) =>
          val ? img !== val : idx !== target.photoIndex
        );
        return {
          ...answers,
          partnerAnswers: {
            ...answers.partnerAnswers,
            [slot]: {
              ...answers.partnerAnswers?.[slot],
              q23_oneLastThing: { ...current, images: nextImages },
            },
          },
          q23_oneLastThing: {
            ...answers.q23_oneLastThing,
            images: (answers.q23_oneLastThing?.images || []).filter(
              (img) => !val || img !== val
            ),
          },
        };
      }
      return {
        ...answers,
        q23_oneLastThing: {
          ...answers.q23_oneLastThing,
          images: (answers.q23_oneLastThing?.images || []).filter((img, idx) =>
            val ? img !== val : idx !== target.photoIndex
          ),
        },
      };
    }

    default:
      return answers;
  }
}

/**
 * Pure helper: replaces a specific photo slot in `answers` with a newly queued photo token.
 */
export function replacePhotoForIssue(
  answers: QuestionnaireAnswers,
  issue: PhotoIssue,
  newToken: string
): QuestionnaireAnswers {
  const { target } = issue;
  const oldVal = target.photoValue || issue.photoValue;

  switch (target.kind) {
    case "couple_photo":
      return { ...answers, couplePhotoUrl: newToken };

    case "q10_vip":
      {
        const members = answers.q10_people?.familyMembers || [];
        const memberId =
          target.memberId ||
          members.find(
            (member) =>
              (!target.side || member.side === target.side) && !member.photoUrl
          )?.id;
        if (!memberId) return answers;
        return {
          ...answers,
          q10_people: {
            ...answers.q10_people,
            familyMembers: members.map((m) =>
              m.id === memberId ? { ...m, photoUrl: newToken } : m
            ),
          },
        };
      }

    case "q10_side_photo": {
      const sideKey = target.side === "groom" ? "groomSide" : "brideSide";
      const existing = answers.q10_people?.[sideKey] || { photos: [], notes: "" };
      const matchIndex = target.photoId
        ? existing.photos.findIndex((photo) => photo.id === target.photoId)
        : oldVal
        ? existing.photos.findIndex((photo) => photo.url === oldVal)
        : -1;
      const nextPhotos =
        matchIndex >= 0
          ? existing.photos.map((photo, index) =>
              index === matchIndex ? { ...photo, url: newToken } : photo
            )
          : [...existing.photos, { id: target.photoId || newToken, url: newToken }];
      return {
        ...answers,
        q10_people: {
          ...answers.q10_people,
          [sideKey]: {
            ...existing,
            photos: nextPhotos,
          },
        },
      };
    }

    case "q10_legacy_tree":
      return {
        ...answers,
        q10_people: { ...answers.q10_people, treePhotoUrl: newToken },
      };

    case "q12_reference": {
      const list = [...(answers.q12_references?.images || [])];
      const idx = oldVal ? list.indexOf(oldVal) : target.photoIndex ?? -1;
      if (idx >= 0) list[idx] = newToken;
      else list.push(newToken);
      return {
        ...answers,
        q12_references: { ...answers.q12_references, images: list },
      };
    }

    case "q13_wardrobe": {
      const sideKey = target.side === "groom" ? "groom" : "bride";
      const grouped = getGroupedWardrobe(answers);
      const currentSide = grouped[sideKey];
      const list = [...currentSide.photos];
      const idx = oldVal ? list.indexOf(oldVal) : target.photoIndex ?? -1;
      if (idx >= 0) list[idx] = newToken;
      else list.push(newToken);
      return {
        ...answers,
        wardrobe: {
          bride: grouped.bride,
          groom: grouped.groom,
          [sideKey]: { ...currentSide, photos: list },
        },
      };
    }

    case "q13_legacy_outfit": {
      const existing = answers.weddingOutfits || {
        links: [],
        images: [],
        notes: "",
      };
      const list = [...(existing.images || [])];
      const idx = oldVal ? list.indexOf(oldVal) : target.photoIndex ?? -1;
      if (idx >= 0) list[idx] = newToken;
      else list.push(newToken);
      return {
        ...answers,
        weddingOutfits: { ...existing, images: list },
      };
    }

    case "q14_decor": {
      const events = sanitizeDecorEvents(
        answers.decorEvents,
        answers.decorMoodBoard
      );
      const activeEvents = usesLatestRequirements(answers)
        ? events
        : events.filter((event) => event.id === "wedding" || event.isLocked);
      const selectedEventId =
        target.eventId ||
        activeEvents.find(
          (event) =>
            (event.images || []).filter((photo) =>
              isRequirementPhotoCountable(
                photo,
                (value) => getPhotoUploadEntry(value)?.status
              )
            ).length < MIN_DECOR_PHOTOS_PER_EVENT
        )?.id;
      if (!selectedEventId) {
        const existing = answers.decorMoodBoard || {
          links: [],
          images: [],
          notes: "",
        };
        const images = [...existing.images];
        const idx = oldVal ? images.indexOf(oldVal) : target.photoIndex ?? -1;
        if (idx >= 0) images[idx] = newToken;
        else images.push(newToken);
        return { ...answers, decorMoodBoard: { ...existing, images } };
      }
      const nextEvents = events.map((ev) => {
        if (ev.id !== selectedEventId) return ev;
        const list = [...(ev.images || [])];
        const idx = oldVal ? list.indexOf(oldVal) : target.photoIndex ?? -1;
        if (idx >= 0) list[idx] = newToken;
        else list.push(newToken);
        return { ...ev, images: list };
      });
      return { ...answers, decorEvents: nextEvents };
    }

    case "q27_one_last_thing": {
      if (target.partnerSlot) {
        const slot = target.partnerSlot;
        const current = answers.partnerAnswers?.[slot]?.q23_oneLastThing || {
          notes: "",
          images: [],
        };
        const list = [...(current.images || [])];
        const idx = oldVal ? list.indexOf(oldVal) : target.photoIndex ?? -1;
        if (idx >= 0) list[idx] = newToken;
        else list.push(newToken);
        return {
          ...answers,
          partnerAnswers: {
            ...answers.partnerAnswers,
            [slot]: {
              ...answers.partnerAnswers?.[slot],
              q23_oneLastThing: { ...current, images: list },
            },
          },
        };
      }
      const list = [...(answers.q23_oneLastThing?.images || [])];
      const idx = oldVal ? list.indexOf(oldVal) : target.photoIndex ?? -1;
      if (idx >= 0) list[idx] = newToken;
      else list.push(newToken);
      return {
        ...answers,
        q23_oneLastThing: { ...answers.q23_oneLastThing, images: list },
      };
    }

    default:
      return answers;
  }
}

export function getUploadCategoryForIssue(issue: PhotoIssue): string {
  switch (issue.target.kind) {
    case "couple_photo":
      return "couple_photo";
    case "q10_vip":
      return issue.target.side === "groom" ? "groom_vip" : "bride_vip";
    case "q10_side_photo":
    case "q10_legacy_tree":
      return issue.target.side === "groom" ? "groom_family" : "bride_family";
    case "q12_reference":
      return "reference";
    case "q13_wardrobe":
    case "q13_legacy_outfit":
      return issue.target.side === "groom" ? "groom_outfit" : "bride_outfit";
    case "q14_decor":
      return "decor_mood";
    case "q27_one_last_thing":
      return "one_last_thing";
    default:
      return "photo";
  }
}

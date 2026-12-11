/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  DecorEventBoard,
  FamilyMember,
  PartnerSlot,
  QuestionnaireAnswers,
} from "../types/questionnaire.ts";
import {
  MIN_DECOR_LINKS_PER_EVENT,
  MIN_DECOR_PHOTOS_PER_EVENT,
  MIN_REFERENCE_LINKS,
  MIN_REFERENCE_PHOTOS,
  MIN_VIP_PER_SIDE,
  MIN_WARDROBE_LINKS,
  MIN_WARDROBE_PHOTOS,
  REQUIRE_COUPLE_PHOTO,
  usesLatestRequirements,
} from "../config/questionnaireRequirements.ts";
import {
  getPhotoUploadEntry,
  isPendingPhotoToken,
  type PhotoUploadStatus,
} from "../lib/photoUploadManager.ts";
import { getGroupedQ10People } from "./familyPeople.ts";
import { getGroupedWardrobe, getWardrobeEventPhotos } from "./wardrobe.ts";
import { isPhaseTwoQuestionnaire } from "../config/questionnaireContent.ts";
import { mergeAllSplitDecorEvents, sanitizeDecorEvents } from "./decorEvents.ts";
import { normalizeWebUrl } from "./webLinks.ts";

/**
 * Checks for the "NEW drafts only" minimums (couple photo, 5 VIPs per side with photos,
 * reference links + photos, wardrobe links + photos, and shared decor links + photos).
 * Callers decide WHEN to apply them (see `usesNewRequirements`) and for WHOM (own side vs both).
 */
export interface RequirementCheck {
  complete: boolean;
  /** Short sentence naming exactly what is missing. Null when complete. */
  message: string | null;
  /** Small counter such as "2 of 5 people added". Null when there is nothing to count. */
  progress: string | null;
}

const OK: RequirementCheck = { complete: true, message: null, progress: null };

export function partnerName(
  answers: Pick<QuestionnaireAnswers, "partner1" | "partner2">,
  slot: PartnerSlot
): string {
  const raw = slot === "partnerA" ? answers.partner1 : answers.partner2;
  const clean = (raw || "").trim();
  return clean || (slot === "partnerA" ? "Partner 1" : "Partner 2");
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

export type RequirementPhotoStatusLookup = (
  photo: string
) => PhotoUploadStatus | undefined;

export function isRequirementPhotoCountable(
  photo: string | undefined,
  statusLookup?: RequirementPhotoStatusLookup
): boolean {
  const clean = photo?.trim();
  if (!clean) return false;
  const status = statusLookup
    ? statusLookup(clean)
    : getPhotoUploadEntry(clean)?.status;
  if (status === "error") return false;
  if (isPendingPhotoToken(clean)) {
    return status === "uploading" || status === "uploaded";
  }
  return true;
}

export function countRequirementPhotos(
  list: readonly string[] | undefined,
  statusLookup?: RequirementPhotoStatusLookup
): number {
  return Array.isArray(list)
    ? list.filter((photo) => isRequirementPhotoCountable(photo, statusLookup)).length
    : 0;
}

export function countValidWebLinks(list: readonly string[] | undefined): number {
  return Array.isArray(list)
    ? list.filter((link) => typeof link === "string" && normalizeWebUrl(link) !== null)
        .length
    : 0;
}

function countFilled(list: readonly string[] | undefined): number {
  return Array.isArray(list)
    ? list.filter((item) => typeof item === "string" && item.trim().length > 0).length
    : 0;
}

export function isVipMemberComplete(
  member: FamilyMember | undefined | null,
  statusLookup?: RequirementPhotoStatusLookup
): boolean {
  return Boolean(
    member &&
      member.name?.trim() &&
      member.relationship?.trim() &&
      isRequirementPhotoCountable(member.photoUrl, statusLookup)
  );
}

/** Question 1: one shared photo of the couple. Either partner adding it unlocks Continue for both. */
export function checkCouplePhoto(
  answers: QuestionnaireAnswers,
  statusLookup?: RequirementPhotoStatusLookup
): RequirementCheck {
  if (!REQUIRE_COUPLE_PHOTO) return OK;
  const hasPhoto = usesLatestRequirements(answers)
    ? isRequirementPhotoCountable(answers.couplePhotoUrl, statusLookup)
    : Boolean(answers.couplePhotoUrl?.trim());
  if (hasPhoto) return OK;
  return {
    complete: false,
    message: "Please add a photo of the two of you to continue",
    progress: "0 of 1 couple photo added",
  };
}

/** Question 10: at least MIN_VIP_PER_SIDE saved people (name, relationship AND photo) on one side. */
export function checkVipSide(
  answers: QuestionnaireAnswers,
  slot: PartnerSlot,
  statusLookup?: RequirementPhotoStatusLookup
): RequirementCheck {
  const grouped = getGroupedQ10People(answers.q10_people);
  const members = slot === "partnerA" ? grouped.bride.members : grouped.groom.members;
  const count = members.filter((m) => isVipMemberComplete(m, statusLookup)).length;
  const progress = `${Math.min(count, MIN_VIP_PER_SIDE)} of ${MIN_VIP_PER_SIDE} people added`;
  if (count >= MIN_VIP_PER_SIDE) {
    return { complete: true, message: null, progress };
  }
  const missing = MIN_VIP_PER_SIDE - count;
  return {
    complete: false,
    message: `${partnerName(answers, slot)}: add ${missing} more ${plural(
      missing,
      "person",
      "people"
    )} with photos to continue`,
    progress,
  };
}

/** Question 12 (shared): at least 1 link and 3 uploaded reference photos. Notes stay optional. */
export function checkReferences(
  answers: QuestionnaireAnswers,
  statusLookup?: RequirementPhotoStatusLookup
): RequirementCheck {
  const updated = usesLatestRequirements(answers);
  const referenceLinks = [
    ...(answers.q12_references?.links || []),
    ...(answers.q12_references?.videoLinks || []),
  ];
  const links = updated
    ? countValidWebLinks(referenceLinks)
    : countFilled(referenceLinks);
  const photos = updated
    ? countRequirementPhotos(answers.q12_references?.images, statusLookup)
    : countFilled(answers.q12_references?.images);
  const parts: string[] = [];
  if (links < MIN_REFERENCE_LINKS) {
    parts.push(
      `${MIN_REFERENCE_LINKS - links} ${plural(
        MIN_REFERENCE_LINKS - links,
        "link",
        "links"
      )} (Pinterest, Instagram or video)`
    );
  }
  if (photos < MIN_REFERENCE_PHOTOS) {
    const need = MIN_REFERENCE_PHOTOS - photos;
    parts.push(`${need} more reference ${plural(need, "photo", "photos")}`);
  }
  const progress = `${Math.min(links, MIN_REFERENCE_LINKS)} of ${MIN_REFERENCE_LINKS} link · ${Math.min(
    photos,
    MIN_REFERENCE_PHOTOS
  )} of ${MIN_REFERENCE_PHOTOS} photos`;
  if (parts.length === 0) return { complete: true, message: null, progress };
  return { complete: false, message: `Add ${parts.join(" and ")} to continue`, progress };
}

/** Question 13: one person's wardrobe tab needs a link and photos; notes are optional. */
export function checkWardrobeSide(
  answers: QuestionnaireAnswers,
  slot: PartnerSlot,
  statusLookup?: RequirementPhotoStatusLookup
): RequirementCheck {
  const grouped = getGroupedWardrobe(answers);
  const side = slot === "partnerA" ? grouped.bride : grouped.groom;
  const updated = usesLatestRequirements(answers);
  const wardrobeLinks = [...side.links, ...(side.videoLinks || [])];
  const links = updated ? countValidWebLinks(wardrobeLinks) : countFilled(wardrobeLinks);
  const photos = updated
    ? countRequirementPhotos(side.photos, statusLookup)
    : countFilled(side.photos);
  const hasNotes = side.notes.trim().length > 0;
  const parts: string[] = [];
  if (links < MIN_WARDROBE_LINKS) {
    parts.push(
      `${MIN_WARDROBE_LINKS - links} inspiration ${plural(MIN_WARDROBE_LINKS - links, "link", "links")}`
    );
  }
  const perEvent = isPhaseTwoQuestionnaire(answers);
  const events = answers.wardrobeEvents || [];
  const missingEvents = perEvent
    ? events.filter((event) => countRequirementPhotos(getWardrobeEventPhotos(side, event.name), statusLookup) < 1)
    : [];
  if (perEvent) {
    if (!events.length) parts.push("an event with at least one outfit photo");
    for (const event of missingEvents) parts.push(`1 outfit photo for ${event.name}`);
  } else if (photos < MIN_WARDROBE_PHOTOS) {
    const need = MIN_WARDROBE_PHOTOS - photos;
    parts.push(`${need} more outfit ${plural(need, "photo", "photos")}`);
  }
  if (!updated && !hasNotes) parts.push("outfit notes");
  const photoProgress = perEvent
    ? `${events.length - missingEvents.length} of ${events.length} events with a photo`
    : `${Math.min(
    photos,
    MIN_WARDROBE_PHOTOS
  )} of ${MIN_WARDROBE_PHOTOS} photos`;
  const progress = `${Math.min(links, MIN_WARDROBE_LINKS)} of ${MIN_WARDROBE_LINKS} link · ${photoProgress}${!updated && hasNotes ? " · notes added" : ""}`;
  if (parts.length === 0) return { complete: true, message: null, progress };
  return {
    complete: false,
    message: `${partnerName(answers, slot)}: add ${parts.join(", ")} to continue`,
    progress,
  };
}

/** One shared Question 14 event board needs one web link and three usable photos. */
export function checkDecorEvent(
  event: Pick<DecorEventBoard, "name" | "links" | "videoLinks" | "images">,
  statusLookup?: RequirementPhotoStatusLookup
): RequirementCheck {
  const links = countValidWebLinks([
    ...event.links,
    ...(event.videoLinks || []),
  ]);
  const images = countRequirementPhotos(event.images, statusLookup);
  const parts: string[] = [];
  if (links < MIN_DECOR_LINKS_PER_EVENT) {
    parts.push("a link");
  }
  if (images < MIN_DECOR_PHOTOS_PER_EVENT) {
    const need = MIN_DECOR_PHOTOS_PER_EVENT - images;
    parts.push(images > 0 ? `${need} more photos` : `${need} photos`);
  }
  const progress = `${event.name}: ${Math.min(links, MIN_DECOR_LINKS_PER_EVENT)} of ${MIN_DECOR_LINKS_PER_EVENT} link · ${Math.min(
    images,
    MIN_DECOR_PHOTOS_PER_EVENT
  )} of ${MIN_DECOR_PHOTOS_PER_EVENT} photos`;
  if (parts.length === 0) return { complete: true, message: null, progress };
  return {
    complete: false,
    message: `${event.name}: add ${parts.join(" and ")}`,
    progress,
  };
}

/** Question 14 is shared: every active event tab needs one link and three photos. */
export function checkDecorEvents(
  answers: QuestionnaireAnswers,
  statusLookup?: RequirementPhotoStatusLookup
): RequirementCheck {
  if (!usesLatestRequirements(answers)) {
    return checkWeddingDecorV2(answers);
  }
  const storedEvents = sanitizeDecorEvents(
    answers.decorEvents,
    answers.decorMoodBoard
  );
  const events = mergeAllSplitDecorEvents(storedEvents);
  const checks = events.map((event) => checkDecorEvent(event, statusLookup));
  const progress = checks.map((check) => check.progress).filter(Boolean).join(" · ");
  const missing = checks
    .filter((check) => !check.complete && check.message)
    .map((check) => check.message)
    .join(". ");
  return missing
    ? { complete: false, message: `${missing} to continue`, progress }
    : { complete: true, message: null, progress: progress || null };
}

/** Version 2 kept only the Wedding event mandatory and counted any saved string. */
function checkWeddingDecorV2(answers: QuestionnaireAnswers): RequirementCheck {
  const wedding = sanitizeDecorEvents(
    answers.decorEvents,
    answers.decorMoodBoard
  ).find((event) => event.id === "wedding" || event.isLocked);
  const links = countFilled(wedding?.links);
  const photos = countFilled(wedding?.images);
  const missing: string[] = [];
  if (links < MIN_DECOR_LINKS_PER_EVENT) missing.push("a link");
  if (photos < MIN_DECOR_PHOTOS_PER_EVENT) {
    const need = MIN_DECOR_PHOTOS_PER_EVENT - photos;
    missing.push(`${need} more ${plural(need, "image", "images")}`);
  }
  const progress = `Wedding: ${Math.min(links, MIN_DECOR_LINKS_PER_EVENT)} of ${MIN_DECOR_LINKS_PER_EVENT} link · ${Math.min(
    photos,
    MIN_DECOR_PHOTOS_PER_EVENT
  )} of ${MIN_DECOR_PHOTOS_PER_EVENT} images`;
  return missing.length
    ? {
        complete: false,
        message: `Wedding event: add ${missing.join(" and ")} to continue`,
        progress,
      }
    : { complete: true, message: null, progress };
}

/** @deprecated Version-2 compatibility helper. */
export const checkWeddingDecor = checkWeddingDecorV2;

/** Merge two people's checks (Together mode: both parts are required). */
export function combineChecks(a: RequirementCheck, b: RequirementCheck): RequirementCheck {
  const progress = [a.progress, b.progress].filter(Boolean).join(" · ") || null;
  if (a.complete && b.complete) return { complete: true, message: null, progress };
  const message = [a, b]
    .filter((c) => !c.complete && c.message)
    .map((c) => (c.message as string).replace(/ to continue$/, ""))
    .join(". ");
  return { complete: false, message: `${message} to continue`, progress };
}

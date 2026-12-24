/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { DraftRecord, PartnerSlot } from "../types/questionnaire.ts";
import { usesNewRequirements } from "../config/questionnaireRequirements.ts";
import { PHASE_ONE_QUESTIONNAIRE_VERSION } from "../config/questionnaireContent.ts";
import {
  checkCouplePhoto,
  checkDecorEvents,
  checkReferences,
  checkVipSide,
  checkWardrobeSide,
} from "./requirements.ts";
import {
  getPartnerDisplayName,
} from "./splitModeHelpers.ts";

export type DraftMissingFilter =
  | "all"
  | "ready"
  | "couple_photo"
  | "vip_family"
  | "references"
  | "wardrobe"
  | "decor";

export interface DraftMissingFilterOption {
  value: DraftMissingFilter;
  label: string;
}

export const DRAFT_MISSING_FILTER_OPTIONS: readonly DraftMissingFilterOption[] =
  [
    { value: "all", label: "All drafts" },
    { value: "ready", label: "Ready to recover" },
    { value: "couple_photo", label: "Missing couple photo" },
    { value: "vip_family", label: "Missing VIP family" },
    { value: "references", label: "Missing references" },
    { value: "wardrobe", label: "Missing wardrobe" },
    { value: "decor", label: "Missing event decor" },
  ];

export interface DraftMissingFlags {
  ready: boolean;
  couplePhoto: boolean;
  vipFamily: boolean;
  references: boolean;
  wardrobe: boolean;
  decor: boolean;
}

/**
 * Read-only completeness hints for the studio. These flags never block couples
 * from continuing or submitting their optional answers.
 */
export function getDraftMissingFlags(
  draft: Pick<DraftRecord, "answers" | "mandatoryRemaining">
): DraftMissingFlags {
  const answers = {
    ...draft.answers,
    questionnaireVersion:
      draft.answers.questionnaireVersion ?? PHASE_ONE_QUESTIONNAIRE_VERSION,
  };
  const couplePhoto =
    usesNewRequirements(answers) && !checkCouplePhoto(answers).complete;
  const vipFamily =
    !checkVipSide(answers, "partnerA").complete ||
    !checkVipSide(answers, "partnerB").complete;
  const references = !checkReferences(answers).complete;
  const wardrobe =
    !checkWardrobeSide(answers, "partnerA").complete ||
    !checkWardrobeSide(answers, "partnerB").complete;
  const decor = !checkDecorEvents(answers).complete;
  const ready = !couplePhoto && !vipFamily && !references && !wardrobe && !decor;

  return {
    ready,
    couplePhoto,
    vipFamily,
    references,
    wardrobe,
    decor,
  };
}


export function matchesDraftMissingFilter(
  draft: Pick<DraftRecord, "answers" | "mandatoryRemaining">,
  filter: DraftMissingFilter
): boolean {
  if (filter === "all") return true;
  const flags = getDraftMissingFlags(draft);
  switch (filter) {
    case "ready":
      return flags.ready;
    case "couple_photo":
      return flags.couplePhoto;
    case "vip_family":
      return flags.vipFamily;
    case "references":
      return flags.references;
    case "wardrobe":
      return flags.wardrobe;
    case "decor":
      return flags.decor;
  }
}

export function countDraftsByMissingFilter(
  drafts: readonly Pick<DraftRecord, "answers" | "mandatoryRemaining">[]
): Record<DraftMissingFilter, number> {
  const counts: Record<DraftMissingFilter, number> = {
    all: drafts.length,
    ready: 0,
    couple_photo: 0,
    vip_family: 0,
    references: 0,
    wardrobe: 0,
    decor: 0,
  };
  for (const draft of drafts) {
    const flags = getDraftMissingFlags(draft);
    if (flags.ready) counts.ready += 1;
    if (flags.couplePhoto) counts.couple_photo += 1;
    if (flags.vipFamily) counts.vip_family += 1;
    if (flags.references) counts.references += 1;
    if (flags.wardrobe) counts.wardrobe += 1;
    if (flags.decor) counts.decor += 1;
  }
  return counts;
}

/**
 * For Separate-mode drafts, names which partner(s) still need to complete
 * a partner-owned requirement (VIP family or wardrobe) for the active filter.
 */
export function describeMissingPartnersForFilter(
  draft: Pick<DraftRecord, "answers" | "fillMode">,
  filter: DraftMissingFilter
): string | null {
  if (draft.fillMode !== "separate") return null;
  if (filter !== "vip_family" && filter !== "wardrobe") return null;

  const missingNames = (["partnerA", "partnerB"] as PartnerSlot[])
    .filter((slot) => {
      if (filter === "vip_family") {
        return !checkVipSide(draft.answers, slot).complete;
      }
      return !checkWardrobeSide(draft.answers, slot).complete;
    })
    .map((slot) => getPartnerDisplayName(draft.answers, slot));

  if (missingNames.length === 0) return null;
  const itemLabel = filter === "vip_family" ? "VIP family" : "wardrobe";
  return `Optional details not added by ${missingNames.join(" & ")}: ${itemLabel}`;
}

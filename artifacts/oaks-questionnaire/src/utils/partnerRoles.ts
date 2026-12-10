import type {
  PartnerRole,
  PartnerRoleAssignments,
  PartnerSlot,
  QuestionnaireAnswers,
} from "../types/questionnaire.ts";
import { getGroupedQ10People } from "./familyPeople.ts";
import { getGroupedWardrobe } from "./wardrobe.ts";

const LEGACY_PARTNER_ROLES: PartnerRoleAssignments = {
  partnerA: "Bride",
  partnerB: "Groom",
};

export function getPartnerRole(
  answers: Pick<QuestionnaireAnswers, "partnerRoles">,
  slot: PartnerSlot,
): PartnerRole {
  return answers.partnerRoles?.[slot] || LEGACY_PARTNER_ROLES[slot];
}

export function getPartnerNameForRole(
  answers: Pick<QuestionnaireAnswers, "partner1" | "partner2" | "partnerRoles">,
  role: PartnerRole,
): string {
  const slot = getPartnerRole(answers, "partnerA") === role ? "partnerA" : "partnerB";
  return (slot === "partnerA" ? answers.partner1 : answers.partner2) || "";
}

export function getRoleLabelForStoredSide(
  answers: Pick<QuestionnaireAnswers, "partnerRoles">,
  side: "bride" | "groom",
): PartnerRole {
  return getPartnerRole(answers, side === "bride" ? "partnerA" : "partnerB");
}

/**
 * Q10's legacy bride/groom keys follow partnerA/partnerB in the questionnaire.
 * Resolve those stored partner slots into the couple's explicit role labels
 * without moving any answer or photo data.
 */
export function getRoleAwareQ10People(answers: QuestionnaireAnswers) {
  const stored = getGroupedQ10People(answers.q10_people);
  const partnerA = stored.bride;
  const partnerB = stored.groom;
  const partnerARole = getPartnerRole(answers, "partnerA");
  const bride = partnerARole === "Bride" ? partnerA : partnerB;
  const groom = partnerARole === "Groom" ? partnerA : partnerB;
  const hasEntry = (side: typeof bride) =>
    side.photos.length > 0 || side.members.length > 0 || Boolean(side.notes.trim());

  return {
    ...stored,
    bride,
    groom,
    hasBrideEntry: hasEntry(bride),
    hasGroomEntry: hasEntry(groom),
  };
}

/**
 * Q13 uses the same legacy partnerA/partnerB storage convention as Q10.
 */
export function getRoleAwareWardrobe(answers: QuestionnaireAnswers) {
  const stored = getGroupedWardrobe(answers);
  const partnerA = stored.bride;
  const partnerB = stored.groom;
  const partnerARole = getPartnerRole(answers, "partnerA");
  const bride = partnerARole === "Bride" ? partnerA : partnerB;
  const groom = partnerARole === "Groom" ? partnerA : partnerB;

  return {
    ...stored,
    bride,
    groom,
    hasBrideContent:
      Boolean(bride.notes.trim()) || bride.links.length > 0 || bride.photos.length > 0,
    hasGroomContent:
      Boolean(groom.notes.trim()) || groom.links.length > 0 || groom.photos.length > 0,
    hasBrideNotes: Boolean(bride.notes.trim()),
    hasGroomNotes: Boolean(groom.notes.trim()),
  };
}

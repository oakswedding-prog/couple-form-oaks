import type {
  PartnerRole,
  PartnerSlot,
  QuestionnaireAnswers,
} from "../types/questionnaire.ts";
import { getGroupedQ10People } from "./familyPeople.ts";
import { getGroupedWardrobe } from "./wardrobe.ts";

const LEGACY_PARTNER_ROLES: Record<PartnerSlot, PartnerRole> = {
  partnerA: "Bride",
  partnerB: "Groom",
};

export function getPartnerRole(
  answers: Pick<QuestionnaireAnswers, "partnerRoles">,
  slot: PartnerSlot,
): PartnerRole {
  return answers.partnerRoles?.[slot] ?? LEGACY_PARTNER_ROLES[slot];
}

export function getPartnerRoleLabel(
  answers: Pick<QuestionnaireAnswers, "partnerRoles" | "partnerRoleLabels">,
  slot: PartnerSlot,
): string {
  const role = getPartnerRole(answers, slot);
  if (role !== "Other") return role;
  return answers.partnerRoleLabels?.[slot]?.trim() || "Other";
}

export function getPartnerName(
  answers: Pick<QuestionnaireAnswers, "partner1" | "partner2">,
  slot: PartnerSlot,
): string {
  return (slot === "partnerA" ? answers.partner1 : answers.partner2) || "";
}

export function getPartnerNameForRole(
  answers: Pick<QuestionnaireAnswers, "partner1" | "partner2" | "partnerRoles">,
  role: "Bride" | "Groom",
): string {
  const slot =
    getPartnerRole(answers, "partnerA") === role
      ? "partnerA"
      : getPartnerRole(answers, "partnerB") === role
        ? "partnerB"
        : null;
  return slot ? getPartnerName(answers, slot) : "";
}

export function getRoleLabelForStoredSide(
  answers: Pick<QuestionnaireAnswers, "partnerRoles" | "partnerRoleLabels">,
  side: "bride" | "groom",
): string {
  return getPartnerRoleLabel(answers, side === "bride" ? "partnerA" : "partnerB");
}

/**
 * Q10's legacy bride/groom keys follow partnerA/partnerB in the questionnaire.
 * Keep the legacy slots intact, then place the named Bride first when that role
 * exists; otherwise preserve partner order. No answers or photos are moved.
 */
export function getRoleAwareQ10People(answers: QuestionnaireAnswers) {
  const stored = getGroupedQ10People(answers.q10_people);
  const partnerA = stored.bride;
  const partnerB = stored.groom;
  const firstSlot: PartnerSlot =
    getPartnerRole(answers, "partnerA") === "Bride"
      ? "partnerA"
      : getPartnerRole(answers, "partnerB") === "Bride"
        ? "partnerB"
        : "partnerA";
  const secondSlot: PartnerSlot = firstSlot === "partnerA" ? "partnerB" : "partnerA";
  const bride = firstSlot === "partnerA" ? partnerA : partnerB;
  const groom = secondSlot === "partnerA" ? partnerA : partnerB;
  const hasEntry = (side: typeof bride) =>
    side.photos.length > 0 || side.members.length > 0 || Boolean(side.notes.trim());

  return {
    ...stored,
    bride,
    groom,
    brideRoleLabel: getPartnerRoleLabel(answers, firstSlot),
    groomRoleLabel: getPartnerRoleLabel(answers, secondSlot),
    bridePartnerSlot: firstSlot,
    groomPartnerSlot: secondSlot,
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
  const firstSlot: PartnerSlot =
    getPartnerRole(answers, "partnerA") === "Bride"
      ? "partnerA"
      : getPartnerRole(answers, "partnerB") === "Bride"
        ? "partnerB"
        : "partnerA";
  const secondSlot: PartnerSlot = firstSlot === "partnerA" ? "partnerB" : "partnerA";
  const bride = firstSlot === "partnerA" ? partnerA : partnerB;
  const groom = secondSlot === "partnerA" ? partnerA : partnerB;

  return {
    ...stored,
    bride,
    groom,
    brideRoleLabel: getPartnerRoleLabel(answers, firstSlot),
    groomRoleLabel: getPartnerRoleLabel(answers, secondSlot),
    bridePartnerSlot: firstSlot,
    groomPartnerSlot: secondSlot,
    hasBrideContent:
      Boolean(bride.notes.trim()) || bride.links.length > 0 || bride.photos.length > 0,
    hasGroomContent:
      Boolean(groom.notes.trim()) || groom.links.length > 0 || groom.photos.length > 0,
    hasBrideNotes: Boolean(bride.notes.trim()),
    hasGroomNotes: Boolean(groom.notes.trim()),
  };
}

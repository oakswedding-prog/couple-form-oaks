/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { QuestionnaireAnswers } from "../types/questionnaire.ts";
import { CURRENT_REQUIREMENTS_VERSION } from "../config/questionnaireRequirements.ts";
import { CURRENT_QUESTIONNAIRE_VERSION } from "../config/questionnaireContent.ts";
import { createDefaultDecorEvents, sanitizeDecorEvents } from "./decorEvents.ts";
import { sanitizeWardrobe } from "./wardrobe.ts";

export function createInitialAnswers(): QuestionnaireAnswers {
  return {
    // New drafts get the current minimums & photo send gate; older drafts keep their saved flags.
    requirementsVersion: CURRENT_REQUIREMENTS_VERSION,
    questionnaireVersion: CURRENT_QUESTIONNAIRE_VERSION,
    photoSendGate: true,
    partner1: "",
    partner2: "",
    weddingDate: "",
    phone: "",
    email: "",
    couplePhotoUrl: undefined,
    coupleAddress: "",
    partnerInstagrams: { partnerA: "", partnerB: "" },
    q1_calls: { aCallsB: "", bCallsA: "" },
    q2_workPassion: { partnerA: "", partnerB: "" },
    q3_firstMeet: "",
    q4_firstImpression: { partnerA: "", partnerB: "" },
    q5_threeWords: ["", "", ""],
    q6_activities: { selected: [], other: "" },
    q7_loveMost: { partnerA: "", partnerB: "" },
    q8_funnyStory: "",
    q9_proposal: { choice: "", story: "" },
    q10_people: {
      familyMembers: [],
      treePhotoUrl: undefined,
      treeNotes: "",
      brideSide: { photos: [], notes: "" },
      groomSide: { photos: [], notes: "" },
    },
    q11_filmFeel: { selected: [], other: "" },
    q12_references: { links: [], videoLinks: [], images: [], notes: "" },
    wardrobe: {
      bride: { notes: "", links: [], videoLinks: [], photos: [] },
      groom: { notes: "", links: [], videoLinks: [], photos: [] },
    },
    wardrobeEvents: [],
    weddingOutfits: { links: [], images: [], notes: "" },
    decorEvents: createDefaultDecorEvents(),
    decorMoodBoard: { links: [], images: [], notes: "" },
    q13_tone: { selected: [], other: "" },
    q14_moments: { selected: [], other: "" },
    q15_captureAvoid: { definitelyCapture: "", pleaseAvoid: "" },
    q15_avoidShooting: "",
    filmSongPreferences: "",
    vendorForm: {},
    q16_nonNegotiables: "",
    q17_emotional: "",
    q18_cameraVersatility: "",
    choosingOaks: "",
    q19_whatMattersMost: { selected: [], other: "" },
    q20_guidanceComfort: "",
    q21_comfortTips: { selected: [], notes: "" },
    q22_futureFeeling: "",
    primaryContact: {
      role: "",
      side: "",
      designation: "",
      gender: "",
      name: "",
      phone: "",
    },
    loveStoryNarrative: "",
    q23_oneLastThing: { notes: "", images: [] },
  };
}

export const INITIAL_ANSWERS: QuestionnaireAnswers = createInitialAnswers();

/**
 * Normalizes locally restored or remotely resumed draft answers without
 * stamping a newer requirementsVersion onto older drafts.
 */
export function sanitizeAnswers(raw: any): QuestionnaireAnswers {
  if (!raw || typeof raw !== "object") return createInitialAnswers();
  const partnerRoles = {
    ...(raw.partnerRoles?.partnerA === "Bride" ||
    raw.partnerRoles?.partnerA === "Groom" ||
    raw.partnerRoles?.partnerA === "Other"
      ? { partnerA: raw.partnerRoles.partnerA }
      : {}),
    ...(raw.partnerRoles?.partnerB === "Bride" ||
    raw.partnerRoles?.partnerB === "Groom" ||
    raw.partnerRoles?.partnerB === "Other"
      ? { partnerB: raw.partnerRoles.partnerB }
      : {}),
  };
  const partnerRoleLabels = partnerRoles
    ? {
        ...(partnerRoles.partnerA === "Other" &&
        typeof raw.partnerRoleLabels?.partnerA === "string" &&
        raw.partnerRoleLabels.partnerA.trim()
          ? { partnerA: raw.partnerRoleLabels.partnerA.trim().slice(0, 48) }
          : {}),
        ...(partnerRoles.partnerB === "Other" &&
        typeof raw.partnerRoleLabels?.partnerB === "string" &&
        raw.partnerRoleLabels.partnerB.trim()
          ? { partnerB: raw.partnerRoleLabels.partnerB.trim().slice(0, 48) }
          : {}),
      }
    : undefined;
  return {
    partner1: typeof raw.partner1 === "string" ? raw.partner1 : "",
    partner2: typeof raw.partner2 === "string" ? raw.partner2 : "",
    ...(Object.keys(partnerRoles).length > 0 ? { partnerRoles } : {}),
    ...(partnerRoleLabels && Object.keys(partnerRoleLabels).length > 0
      ? { partnerRoleLabels }
      : {}),
    weddingDate: typeof raw.weddingDate === "string" ? raw.weddingDate : "",
    phone: typeof raw.phone === "string" ? raw.phone : "",
    email: typeof raw.email === "string" ? raw.email : "",
    couplePhotoUrl:
      typeof raw.couplePhotoUrl === "string" ? raw.couplePhotoUrl : undefined,
    coupleAddress: typeof raw.coupleAddress === "string" ? raw.coupleAddress : "",
    partnerInstagrams: {
      partnerA: typeof raw.partnerInstagrams?.partnerA === "string"
        ? raw.partnerInstagrams.partnerA
        : "",
      partnerB: typeof raw.partnerInstagrams?.partnerB === "string"
        ? raw.partnerInstagrams.partnerB
        : "",
    },
    q1_calls: {
      aCallsB:
        typeof raw.q1_calls === "object" && raw.q1_calls
          ? (raw.q1_calls.aCallsB ?? "")
          : "",
      bCallsA:
        typeof raw.q1_calls === "object" && raw.q1_calls
          ? (raw.q1_calls.bCallsA ?? "")
          : "",
    },
    q2_workPassion: {
      partnerA:
        typeof raw.q2_workPassion === "object" && raw.q2_workPassion
          ? (raw.q2_workPassion.partnerA ?? "")
          : typeof raw.q2_workPassion === "string"
            ? raw.q2_workPassion
            : "",
      partnerB:
        typeof raw.q2_workPassion === "object" && raw.q2_workPassion
          ? (raw.q2_workPassion.partnerB ?? "")
          : "",
    },
    q3_firstMeet: typeof raw.q3_firstMeet === "string" ? raw.q3_firstMeet : "",
    q4_firstImpression: {
      partnerA:
        typeof raw.q4_firstImpression === "object" && raw.q4_firstImpression
          ? (raw.q4_firstImpression.partnerA ?? "")
          : typeof raw.q4_firstImpression === "string"
            ? raw.q4_firstImpression
            : "",
      partnerB:
        typeof raw.q4_firstImpression === "object" && raw.q4_firstImpression
          ? (raw.q4_firstImpression.partnerB ?? "")
          : "",
    },
    q5_threeWords:
      Array.isArray(raw.q5_threeWords) && raw.q5_threeWords.length === 3
        ? [
            raw.q5_threeWords[0] ?? "",
            raw.q5_threeWords[1] ?? "",
            raw.q5_threeWords[2] ?? "",
          ]
        : ["", "", ""],
    q6_activities: {
      selected: Array.isArray(raw.q6_activities?.selected)
        ? raw.q6_activities.selected
        : [],
      other:
        typeof raw.q6_activities?.other === "string"
          ? raw.q6_activities.other
          : "",
    },
    q7_loveMost: {
      partnerA:
        typeof raw.q7_loveMost === "object" && raw.q7_loveMost
          ? (raw.q7_loveMost.partnerA ?? "")
          : typeof raw.q7_loveMost === "string"
            ? raw.q7_loveMost
            : "",
      partnerB:
        typeof raw.q7_loveMost === "object" && raw.q7_loveMost
          ? (raw.q7_loveMost.partnerB ?? "")
          : "",
    },
    q8_funnyStory:
      typeof raw.q8_funnyStory === "string" ? raw.q8_funnyStory : "",
    q9_proposal: {
      choice: raw.q9_proposal?.choice ?? "",
      story: raw.q9_proposal?.story ?? "",
    },
    q10_people: {
      familyMembers: Array.isArray(raw.q10_people?.familyMembers)
        ? raw.q10_people.familyMembers
        : [],
      treePhotoUrl: raw.q10_people?.treePhotoUrl,
      treeNotes:
        typeof raw.q10_people?.treeNotes === "string"
          ? raw.q10_people.treeNotes
          : "",
      brideSide: {
        photos: Array.isArray(raw.q10_people?.brideSide?.photos)
          ? raw.q10_people.brideSide.photos
          : [],
        notes:
          typeof raw.q10_people?.brideSide?.notes === "string"
            ? raw.q10_people.brideSide.notes
            : "",
      },
      groomSide: {
        photos: Array.isArray(raw.q10_people?.groomSide?.photos)
          ? raw.q10_people.groomSide.photos
          : [],
        notes:
          typeof raw.q10_people?.groomSide?.notes === "string"
            ? raw.q10_people.groomSide.notes
            : "",
      },
    },
    q11_filmFeel: {
      selected: Array.isArray(raw.q11_filmFeel?.selected)
        ? raw.q11_filmFeel.selected
        : Array.isArray(raw.q11_filmFeel)
          ? raw.q11_filmFeel
          : typeof raw.q11_filmFeel === "string" && raw.q11_filmFeel
            ? [raw.q11_filmFeel]
            : [],
      other:
        typeof raw.q11_filmFeel?.other === "string"
          ? raw.q11_filmFeel.other
          : "",
    },
    q12_references: {
      links: Array.isArray(raw.q12_references?.links)
        ? raw.q12_references.links
        : [],
      videoLinks: Array.isArray(raw.q12_references?.videoLinks)
        ? raw.q12_references.videoLinks.filter((link: unknown) => typeof link === "string")
        : [],
      images: Array.isArray(raw.q12_references?.images)
        ? raw.q12_references.images
        : [],
      notes:
        typeof raw.q12_references?.notes === "string"
          ? raw.q12_references.notes
          : "",
    },
    wardrobe: sanitizeWardrobe(raw.wardrobe),
    wardrobeEvents: Array.isArray(raw.wardrobeEvents)
      ? raw.wardrobeEvents
          .filter((event: any) => event && typeof event === "object" &&
            typeof event.id === "string" && typeof event.name === "string")
          .map((event: any) => {
            const cleanSide = (side: any) => ({
              designerName: typeof side?.designerName === "string" ? side.designerName : "",
              designerInstagramUrl: typeof side?.designerInstagramUrl === "string" ? side.designerInstagramUrl : "",
              storeName: typeof side?.storeName === "string" ? side.storeName : "",
              storeInstagramUrl: typeof side?.storeInstagramUrl === "string" ? side.storeInstagramUrl : "",
            });
            return {
              id: event.id,
              name: event.name,
              ...(event.partnerA && typeof event.partnerA === "object"
                ? { partnerA: cleanSide(event.partnerA) }
                : {}),
              ...(event.partnerB && typeof event.partnerB === "object"
                ? { partnerB: cleanSide(event.partnerB) }
                : {}),
            };
          })
      : [],
    weddingOutfits: {
      links: Array.isArray(raw.weddingOutfits?.links)
        ? raw.weddingOutfits.links
        : [],
      images: Array.isArray(raw.weddingOutfits?.images)
        ? raw.weddingOutfits.images
        : [],
      notes:
        typeof raw.weddingOutfits?.notes === "string"
          ? raw.weddingOutfits.notes
          : "",
    },
    decorEvents: sanitizeDecorEvents(raw.decorEvents, raw.decorMoodBoard),
    decorMoodBoard: {
      links: Array.isArray(raw.decorMoodBoard?.links)
        ? raw.decorMoodBoard.links
        : [],
      images: Array.isArray(raw.decorMoodBoard?.images)
        ? raw.decorMoodBoard.images
        : [],
      notes:
        typeof raw.decorMoodBoard?.notes === "string"
          ? raw.decorMoodBoard.notes
          : "",
    },
    q13_tone: {
      selected: Array.isArray(raw.q13_tone?.selected)
        ? raw.q13_tone.selected
        : Array.isArray(raw.q13_tone)
          ? raw.q13_tone
          : typeof raw.q13_tone === "string" && raw.q13_tone
            ? [raw.q13_tone]
            : [],
      other:
        typeof raw.q13_tone?.other === "string" ? raw.q13_tone.other : "",
    },
    q14_moments: {
      selected: Array.isArray(raw.q14_moments?.selected)
        ? raw.q14_moments.selected
        : [],
      other:
        typeof raw.q14_moments?.other === "string"
          ? raw.q14_moments.other
          : "",
    },
    q15_captureAvoid: {
      definitelyCapture:
        typeof raw.q15_captureAvoid === "object" && raw.q15_captureAvoid
          ? (raw.q15_captureAvoid.definitelyCapture ?? "")
          : "",
      pleaseAvoid:
        typeof raw.q15_captureAvoid === "object" && raw.q15_captureAvoid
          ? (raw.q15_captureAvoid.pleaseAvoid ?? "")
          : "",
    },
    ...(typeof raw.q15_avoidShooting === "string"
      ? { q15_avoidShooting: raw.q15_avoidShooting }
      : {}),
    filmSongPreferences:
      typeof raw.filmSongPreferences === "string" ? raw.filmSongPreferences : "",
    vendorForm: raw.vendorForm && typeof raw.vendorForm === "object"
      ? Object.fromEntries(
          Object.entries(raw.vendorForm).map(([key, value]) => {
            const entry =
              value && typeof value === "object"
                ? (value as Record<string, unknown>)
                : {};
            return [
              key,
              {
                businessName:
                  typeof entry.businessName === "string" ? entry.businessName : "",
                instagramUrl:
                  typeof entry.instagramUrl === "string" ? entry.instagramUrl : "",
                contactNumber:
                  typeof entry.contactNumber === "string" ? entry.contactNumber : "",
                notApplicable: entry.notApplicable === true,
              },
            ];
          })
        )
      : {},
    q16_nonNegotiables:
      typeof raw.q16_nonNegotiables === "string" ? raw.q16_nonNegotiables : "",
    q17_emotional:
      typeof raw.q17_emotional === "string" ? raw.q17_emotional : "",
    q18_cameraVersatility:
      typeof raw.q18_cameraVersatility === "string"
        ? raw.q18_cameraVersatility
        : "",
    choosingOaks: typeof raw.choosingOaks === "string" ? raw.choosingOaks : "",
    q19_whatMattersMost: {
      selected: Array.isArray(raw.q19_whatMattersMost?.selected)
        ? raw.q19_whatMattersMost.selected
        : [],
      other:
        typeof raw.q19_whatMattersMost?.other === "string"
          ? raw.q19_whatMattersMost.other
          : "",
    },
    q20_guidanceComfort:
      typeof raw.q20_guidanceComfort === "string"
        ? raw.q20_guidanceComfort
        : "",
    q21_comfortTips: {
      selected: Array.isArray(raw.q21_comfortTips?.selected)
        ? raw.q21_comfortTips.selected
        : [],
      notes:
        typeof raw.q21_comfortTips?.notes === "string"
          ? raw.q21_comfortTips.notes
          : "",
    },
    q22_futureFeeling:
      typeof raw.q22_futureFeeling === "string" ? raw.q22_futureFeeling : "",
    primaryContact: {
      role:
        raw.primaryContact?.role === "Bride" ||
        raw.primaryContact?.role === "Groom" ||
        raw.primaryContact?.role === "Someone else"
          ? raw.primaryContact.role
          : "",
      side:
        raw.primaryContact?.side === "Bride's side" ||
        raw.primaryContact?.side === "Groom's side"
          ? raw.primaryContact.side
          : "",
      designation:
        typeof raw.primaryContact?.designation === "string"
          ? raw.primaryContact.designation
          : "",
      gender:
        raw.primaryContact?.gender === "Man" ||
        raw.primaryContact?.gender === "Woman"
          ? raw.primaryContact.gender
          : "",
      name:
        typeof raw.primaryContact?.name === "string"
          ? raw.primaryContact.name
          : "",
      phone:
        typeof raw.primaryContact?.phone === "string"
          ? raw.primaryContact.phone
          : "",
    },
    loveStoryNarrative:
      typeof raw.loveStoryNarrative === "string" ? raw.loveStoryNarrative : "",
    q23_oneLastThing: {
      notes:
        typeof raw.q23_oneLastThing?.notes === "string"
          ? raw.q23_oneLastThing.notes
          : "",
      images: Array.isArray(raw.q23_oneLastThing?.images)
        ? raw.q23_oneLastThing.images
        : [],
    },
    ...(typeof raw.requirementsVersion === "number"
      ? { requirementsVersion: raw.requirementsVersion }
      : {}),
    questionnaireVersion:
      typeof raw.questionnaireVersion === "number"
        ? raw.questionnaireVersion
        : 1,
    ...(raw.photoSendGate === true ? { photoSendGate: true } : {}),
    ...(raw.fillMode === "separate" || raw.fillMode === "together"
      ? { fillMode: raw.fillMode }
      : {}),
    ...(raw.partnerAnswers && typeof raw.partnerAnswers === "object"
      ? { partnerAnswers: raw.partnerAnswers }
      : {}),
    ...(raw.decorEventsMap && typeof raw.decorEventsMap === "object"
      ? { decorEventsMap: raw.decorEventsMap }
      : {}),
    ...(raw.fieldMeta && typeof raw.fieldMeta === "object"
      ? { fieldMeta: raw.fieldMeta }
      : {}),
  };
}

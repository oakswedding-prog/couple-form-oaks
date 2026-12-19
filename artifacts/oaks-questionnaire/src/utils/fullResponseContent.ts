import type {
  DecorEventBoard,
  FamilyMember,
  QuestionnaireAnswers,
  SubmissionRecord,
} from "../types/questionnaire.ts";
import {
  getQuestionSteps,
  getVisibleQuestionNumber,
  isLegacyQuestionnaire,
  isPhaseTwoQuestionnaire,
} from "../config/questionnaireContent.ts";
import { usesLatestRequirements } from "../config/questionnaireRequirements.ts";
import {
  getGroupedDecorEvents,
} from "./decorEvents.ts";
import { getRoleAwareQ10People, getRoleAwareWardrobe } from "./partnerRoles.ts";
import { getLabelledOverlayDisplay, syncDecorMapAndArray } from "./splitModeHelpers.ts";
import { getWardrobePhotoEvents } from "./wardrobe.ts";

export interface FullResponseMedia {
  src: string;
  label: string;
}

export interface FullResponseQuestion {
  internalStep: number;
  number: number;
  prompt: string;
  answerLines: string[];
  images: FullResponseMedia[];
}

export interface FullResponseChapter {
  title: string;
  questions: FullResponseQuestion[];
}

const CHAPTERS: Array<{ title: string; steps: number[] }> = [
  { title: "Your Story", steps: [1, 26, 2, 3, 4, 5, 6, 7, 8, 9] },
  { title: "Your People", steps: [10] },
  { title: "The Look and Feel", steps: [11, 31, 12, 13, 14, 15] },
  { title: "Your Day", steps: [16, 17, 18, 19] },
  { title: "Working Together", steps: [20, 21, 22, 23, 24, 25] },
  { title: "One Last Thing", steps: [27] },
  { title: "Vendor Form", steps: [30] },
];

function text(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value.map(text).filter(Boolean).join(", ");
  }
  return "";
}

function addImage(
  images: FullResponseMedia[],
  src: unknown,
  label: string,
): void {
  if (typeof src !== "string" || !src.trim()) return;
  const cleanSrc = src.trim();
  if (!images.some((image) => image.src === cleanSrc)) {
    images.push({ src: cleanSrc, label });
  }
}

function overlayLines(
  answers: QuestionnaireAnswers,
  key: Parameters<typeof getLabelledOverlayDisplay>[1],
): string[] {
  const display = getLabelledOverlayDisplay(answers, key);
  if (display.isSplit) {
    return [
      `${display.partnerALabel}: ${display.partnerAValue || "Not answered"}`,
      `${display.partnerBLabel}: ${display.partnerBValue || "Not answered"}`,
    ];
  }
  return [display.singleValue || "Not answered"];
}

function familyMemberLines(
  member: FamilyMember,
  add: (label: string, value: unknown) => void,
  images: FullResponseMedia[],
  label: string,
): void {
  add(`${label} name`, member.name);
  add(`${label} relationship`, member.relationship);
  add(`${label} capture priority`, member.mustCapture ? "Must capture" : "Standard");
  if (member.photoUrl) addImage(images, member.photoUrl, `${label} photo — ${member.name}`);
}

function getQuestionContent(
  step: number,
  submission: SubmissionRecord,
): { prompt: string; lines: string[]; images: FullResponseMedia[] } {
  const answers = submission.answers;
  const p1 = text(answers.partner1 || submission.partner1) || "Partner 1";
  const p2 = text(answers.partner2 || submission.partner2) || "Partner 2";
  const legacy = isLegacyQuestionnaire(answers);
  const phaseTwo = isPhaseTwoQuestionnaire(answers);
  const lines: string[] = [];
  const images: FullResponseMedia[] = [];
  const add = (label: string, value: unknown, fallback = "Not answered") => {
    lines.push(`${label}: ${text(value) || fallback}`);
  };
  const addList = (label: string, values: unknown[] | undefined) => {
    const clean = (values || []).map(text).filter(Boolean);
    add(label, clean.join(", "));
  };
  let prompt = "";

  switch (step) {
    case 1:
      prompt = legacy ? "What do you call each other?" : "Couple photo";
      if (legacy) {
        add(`${p1} calls ${p2}`, answers.q1_calls?.aCallsB);
        add(`${p2} calls ${p1}`, answers.q1_calls?.bCallsA);
      }
      add(
        "Couple photo",
        answers.couplePhotoUrl ? "Attached" : "",
        "Not provided",
      );
      addImage(images, answers.couplePhotoUrl, "Couple photo");
      if (phaseTwo) {
        if (answers.coupleAddress?.trim()) add("Couple address", answers.coupleAddress);
        if (answers.partnerInstagrams?.partnerA?.trim()) {
          add(`${p1}'s Instagram`, answers.partnerInstagrams.partnerA);
        }
        if (answers.partnerInstagrams?.partnerB?.trim()) {
          add(`${p2}'s Instagram`, answers.partnerInstagrams.partnerB);
        }
      }
      break;
    case 2:
      prompt = "What do you both do for living and what are you truly passionate about doing?";
      add(`${p1}'s work and passions`, answers.q2_workPassion?.partnerA);
      add(`${p2}'s work and passions`, answers.q2_workPassion?.partnerB);
      break;
    case 3:
      prompt = "How did you first meet?";
      add("Answer", answers.q3_firstMeet);
      break;
    case 4:
      prompt = "What was your first impression of each other?";
      add(`${p1}'s first impression`, answers.q4_firstImpression?.partnerA);
      add(`${p2}'s first impression`, answers.q4_firstImpression?.partnerB);
      break;
    case 5:
      prompt = "How would you describe yourselves as a couple in three words?";
      addList("Words", answers.q5_threeWords);
      break;
    case 6:
      prompt = "What do you enjoy doing together?";
      addList("Activities", answers.q6_activities?.selected);
      if (answers.q6_activities?.other?.trim()) add("Other", answers.q6_activities.other);
      break;
    case 7:
      prompt = "What do you love most about each other?";
      add(`${p1} loves most`, answers.q7_loveMost?.partnerA);
      add(`${p2} loves most`, answers.q7_loveMost?.partnerB);
      break;
    case 8:
      prompt = "Is there a funny story, inside joke, or special moment that defines your relationship?";
      add("Answer", answers.q8_funnyStory);
      break;
    case 9:
      prompt = "How did the proposal happen? (If applicable.)";
      if (answers.q9_proposal?.choice === "na") {
        add("Answer", "Not applicable");
      } else {
        add("Story", answers.q9_proposal?.story);
      }
      break;
    case 10: {
      prompt = "Who are the most important people you want us to capture?";
      const grouped = getRoleAwareQ10People(answers);
      const sideEntries = [
        { label: `${grouped.brideRoleLabel}'s side`, side: grouped.bride },
        { label: `${grouped.groomRoleLabel}'s side`, side: grouped.groom },
      ];
      for (const { label, side } of sideEntries) {
        add(
          `${label} entries`,
          side.members.length || side.photos.length || side.notes.trim()
            ? "Provided"
            : "No entries",
        );
        side.members.forEach((member, index) =>
          familyMemberLines(member, add, images, `${label} VIP ${index + 1}`),
        );
        side.photos.forEach((photo, index) => {
          const photoLabel = photo.caption?.trim() || `${label} photo ${index + 1}`;
          add(`${label} photo ${index + 1}`, photo.mustCapture ? `${photoLabel} · Must capture` : photoLabel);
          addImage(images, photo.url, photoLabel);
        });
        if (side.notes.trim()) add(`${label} notes`, side.notes);
      }
      grouped.sharedMembers.forEach((member, index) =>
        familyMemberLines(member, add, images, `Shared VIP ${index + 1}`),
      );
      if (grouped.legacyTreeNotes) add("Legacy family notes", grouped.legacyTreeNotes);
      if (grouped.legacyTreePhotoUrl) {
        add("Legacy family tree photo", "Attached");
        addImage(images, grouped.legacyTreePhotoUrl, "Legacy family tree photo");
      }
      break;
    }
    case 11:
      prompt = "How do you want your wedding photographs and films to feel?";
      lines.push(...overlayLines(answers, "q11_filmFeel"));
      break;
    case 31:
      prompt = "Song preferences for your wedding film";
      add("Answer", answers.filmSongPreferences);
      break;
    case 12:
      prompt = "Are there any photographers, films, or Pinterest references you love?";
      if (answers.q12_references?.notes?.trim()) add("Notes", answers.q12_references.notes);
      addList("Links", answers.q12_references?.links);
      addList("Video links", answers.q12_references?.videoLinks);
      (answers.q12_references?.images || []).forEach((image, index) => {
        add(`Reference image ${index + 1}`, "Attached");
        addImage(images, image, `Reference image ${index + 1}`);
      });
      break;
    case 13: {
      prompt = "Have you finalised your wedding wardrobe? Share your outfit plans, colour preferences, and styling ideas. Knowing these details helps us plan your photography and films more thoughtfully.";
      const grouped = getRoleAwareWardrobe(answers);
      if (grouped.legacyShared) {
        add("Shared wardrobe notes", grouped.legacyShared.notes);
        addList("Shared wardrobe links", grouped.legacyShared.links);
        addList("Shared wardrobe video links", grouped.legacyShared.videoLinks);
        grouped.legacyShared.photos.forEach((photo, index) => {
          add(`Shared outfit photo ${index + 1}`, "Attached");
          addImage(images, photo, `Shared outfit photo ${index + 1}`);
        });
      } else {
        const sides = [
          { label: `${grouped.brideRoleLabel}'s wardrobe`, side: grouped.bride },
          { label: `${grouped.groomRoleLabel}'s wardrobe`, side: grouped.groom },
        ];
        for (const { label, side } of sides) {
          if (side.notes.trim()) add(`${label} notes`, side.notes);
          addList(`${label} links`, side.links);
          addList(`${label} video links`, side.videoLinks);
          const events = getWardrobePhotoEvents(side);
          side.photos.forEach((photo, index) => {
            const eventName = events[index];
            const photoLabel = eventName
              ? `${label} — ${eventName} photo ${index + 1}`
              : `${label} — photo ${index + 1}`;
            add(photoLabel, "Attached");
            addImage(images, photo, photoLabel);
          });
        }
      }
      (answers.wardrobeEvents || []).forEach((event) => {
        add("Wardrobe event", event.name);
        (["partnerA", "partnerB"] as const).forEach((slot) => {
          const details = event[slot];
          const partnerName = slot === "partnerA" ? p1 : p2;
          if (!details) return;
          if (details.designerName) add(`${partnerName} designer`, details.designerName);
          if (details.designerInstagramUrl) add(`${partnerName} designer Instagram`, details.designerInstagramUrl);
          if (details.storeName) add(`${partnerName} store`, details.storeName);
          if (details.storeInstagramUrl) add(`${partnerName} store Instagram`, details.storeInstagramUrl);
        });
      });
      break;
    }
    case 14: {
      prompt = "Do you have a wedding decor mood board or any visual references for your celebration?";
      const syncedAnswers = syncDecorMapAndArray(answers);
      const grouped = getGroupedDecorEvents(syncedAnswers);
      const showAllEvents = usesLatestRequirements(answers);
      const events = showAllEvents ? grouped.events : grouped.populatedEvents;
      events.forEach((event: DecorEventBoard) => {
        add("Event", event.name);
        if (event.notes.trim()) add(`${event.name} notes`, event.notes);
        addList(`${event.name} links`, event.links);
        addList(`${event.name} video links`, event.videoLinks);
        event.images.forEach((image, index) => {
          const label = `${event.name} decor image ${index + 1}`;
          add(label, "Attached");
          addImage(images, image, label);
        });
        if (showAllEvents && !event.notes.trim() && !event.links.length &&
          !event.videoLinks?.length && !event.images.length) {
          add(`${event.name} references`, "Not provided");
        }
      });
      break;
    }
    case 15:
      prompt = "What tone are you expecting to set for your wedding day";
      lines.push(...overlayLines(answers, "q13_tone"));
      break;
    case 16:
      prompt = "What are the moments you are most looking forward to during your wedding?";
      lines.push(...overlayLines(answers, "q14_moments"));
      break;
    case 17:
      prompt = phaseTwo
        ? "Is there anything you definitely want us to avoid shooting?"
        : "Is there anything you definitely want us to capture or avoid?";
      if (phaseTwo) {
        lines.push(...overlayLines(answers, "q15_avoidShooting"));
      } else {
        const display = getLabelledOverlayDisplay(answers, "q15_captureAvoid");
        if (display.isSplit) {
          lines.push(
            `${display.partnerALabel}: ${display.partnerAValue || "Not answered"}`,
            `${display.partnerBLabel}: ${display.partnerBValue || "Not answered"}`,
          );
        } else {
          add("Definitely capture", answers.q15_captureAvoid?.definitelyCapture);
          add("Please avoid", answers.q15_captureAvoid?.pleaseAvoid);
        }
      }
      break;
    case 18:
      prompt = "Please mention your non negotiables in your films and photographs?";
      lines.push(...overlayLines(answers, "q16_nonNegotiables"));
      break;
    case 19:
      prompt = "Who do you think is going to be more emotional during wedding?";
      lines.push(...overlayLines(answers, "q17_emotional"));
      break;
    case 20:
      prompt = "How versatile are you with the camera?";
      lines.push(...overlayLines(answers, "q18_cameraVersatility"));
      break;
    case 21:
      prompt = "What mattered most to you when choosing OAKS Wedding to capture your wedding?";
      lines.push(...overlayLines(answers, "choosingOaks"));
      break;
    case 22:
      prompt = "How comfortable are you with being guided or directed during portraits and filming?";
      lines.push(...overlayLines(answers, "q20_guidanceComfort"));
      break;
    case 23:
      prompt = "Is there anything that would help you feel more comfortable in front of the camera?";
      lines.push(...overlayLines(answers, "q21_comfortTips"));
      break;
    case 24:
      prompt = "What do you hope to feel when you watch your wedding film years from now?";
      lines.push(...overlayLines(answers, "q22_futureFeeling"));
      break;
    case 25: {
      prompt = "Who should be our primary point of contact for wedding-related communication and coordination?";
      const contact = answers.primaryContact;
      add("Role", contact?.role);
      if (contact?.role === "Someone else") {
        if (contact.side) add("Side", contact.side);
        if (contact.designation || contact.gender) add("Designation", contact.designation || contact.gender);
      }
      add("Name", contact?.name);
      add("Phone / WhatsApp", contact?.phone);
      break;
    }
    case 26:
      prompt = "Last but not least, we'd love to hear your story. How did your journey begin, and what would you love us to know about the two of you?";
      add("Answer", answers.loveStoryNarrative);
      break;
    case 27: {
      prompt = "Is there anything else you'd like to let us know?";
      const display = getLabelledOverlayDisplay(answers, "q23_oneLastThing");
      if (display.isSplit) {
        lines.push(
          `${display.partnerALabel}: ${display.partnerAValue || "Not answered"}`,
          `${display.partnerBLabel}: ${display.partnerBValue || "Not answered"}`,
        );
        for (const slot of ["partnerA", "partnerB"] as const) {
          const answer = answers.partnerAnswers?.[slot]?.q23_oneLastThing;
          const partnerName = slot === "partnerA" ? p1 : p2;
          answer?.images?.forEach((image, index) =>
            addImage(images, image, `${partnerName} — attached photo ${index + 1}`),
          );
        }
      } else {
        add("Notes", answers.q23_oneLastThing?.notes);
        (answers.q23_oneLastThing?.images || []).forEach((image, index) => {
          add(`Attached photo ${index + 1}`, "Attached");
          addImage(images, image, `Attached photo ${index + 1}`);
        });
      }
      break;
    }
    case 30:
      prompt = "Wedding vendors";
      for (const [key, label] of [
        ["weddingDecorator", "Wedding decorator"],
        ["weddingPlanner", "Wedding planner"],
        ["makeupArtist", "Makeup artist"],
        ["dj", "DJ"],
        ["florist", "Florist"],
        ["draper", "Draper"],
        ["hairStylist", "Hair stylist"],
        ["socialMediaTeam", "Social media team"],
        ["caterers", "Caterers"],
        ["band", "Band"],
      ] as const) {
        const vendor = answers.vendorForm?.[key];
        if (vendor?.notApplicable) {
          add(label, "Not hired yet / Not applicable");
          continue;
        }
        const details = [
          vendor?.businessName?.trim() ? `Name: ${vendor.businessName.trim()}` : "",
          vendor?.contactNumber?.trim() ? `Contact: ${vendor.contactNumber.trim()}` : "",
          vendor?.instagramUrl?.trim() ? `Instagram: ${vendor.instagramUrl.trim()}` : "",
        ].filter(Boolean);
        add(label, details.join(" · "));
      }
      break;
    default:
      prompt = "Questionnaire response";
      add("Answer", "");
  }

  const uniqueLines = Array.from(new Set(lines.filter(Boolean)));
  return {
    prompt,
    lines: uniqueLines.length
      ? uniqueLines
      : images.length
        ? [`${images.length} photo${images.length === 1 ? "" : "s"} attached`]
        : ["Not answered"],
    images,
  };
}

export function buildFullResponseChapters(
  submission: SubmissionRecord,
): FullResponseChapter[] {
  const answers = submission.answers;
  const visibleSteps = new Set(getQuestionSteps(answers));
  const phaseTwo = isPhaseTwoQuestionnaire(answers);
  return CHAPTERS.map((chapter) => {
    const steps =
      chapter.title === "Your Story" && !phaseTwo
        ? chapter.steps.filter((step) => step !== 26)
        : chapter.title === "One Last Thing" && !phaseTwo
          ? [26, 27]
          : chapter.steps;
    return {
      title: chapter.title,
      questions: steps
      .filter((step) => visibleSteps.has(step))
      .map((step) => {
        const content = getQuestionContent(step, submission);
        return {
          internalStep: step,
          number: getVisibleQuestionNumber(step, answers),
          prompt: content.prompt,
          answerLines: content.lines,
          images: content.images,
        };
      }),
    };
  }).filter((chapter) => chapter.questions.length > 0);
}

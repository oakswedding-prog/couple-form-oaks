/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type FamilySide = "bride" | "groom" | "sideA" | "sideB" | "both";

export interface SideFamilyPhoto {
  id: string;
  url: string;
  caption?: string;
  mustCapture?: boolean;
}

export interface FamilySideData {
  photos: SideFamilyPhoto[];
  notes: string;
}

export interface FamilyMember {
  id: string;
  name: string;
  relationship: string;
  side: FamilySide;
  mustCapture: boolean;
  photoUrl?: string;
}

export interface WardrobeSideData {
  notes: string;
  links: string[];
  photos: string[];
  videoLinks?: string[];
  /** Optional event name for each photo, stored at the matching photos index. */
  photoEvents?: string[];
}

export interface WardrobeEventPartnerDetails {
  designerName?: string;
  designerInstagramUrl?: string;
  storeName?: string;
  storeInstagramUrl?: string;
}

export interface WardrobeEventDetails {
  id: string;
  name: string;
  partnerA?: WardrobeEventPartnerDetails;
  partnerB?: WardrobeEventPartnerDetails;
}

export interface DecorEventBoard {
  id: string;
  name: string;
  isLocked?: boolean;
  links: string[];
  videoLinks?: string[];
  images: string[];
  notes: string;
  /** Set when this board is one side of an event that was split "Separate for each side". */
  splitGroupId?: string;
  /** Which partner owns this board when it is one side of a split event. */
  splitSide?: PartnerSlot;
}

export type FillMode = "together" | "separate";

export type PartnerSlot = "partnerA" | "partnerB";
export type PartnerRole = "Bride" | "Groom" | "Other";
export type PartnerRoleAssignments = Partial<Record<PartnerSlot, PartnerRole>>;
export type PartnerRoleLabels = Partial<Record<PartnerSlot, string>>;

export interface PartnerSpecificAnswers {
  q11_filmFeel?: { selected: string[]; other: string };
  q13_tone?: { selected: string[]; other: string };
  q14_moments?: { selected: string[]; other: string };
  q15_captureAvoid?: { definitelyCapture: string; pleaseAvoid: string };
  q15_avoidShooting?: string;
  q16_nonNegotiables?: string;
  q17_emotional?: string;
  q18_cameraVersatility?: string;
  choosingOaks?: string;
  q20_guidanceComfort?: string;
  q21_comfortTips?: { selected: string[]; notes: string };
  q22_futureFeeling?: string;
  q23_oneLastThing?: { notes: string; images: string[] };
}

export interface PartnerAnswersMap {
  partnerA?: PartnerSpecificAnswers;
  partnerB?: PartnerSpecificAnswers;
  /** In Together mode, tracks whether a perPerson overlay step uses one shared answer (defaults to true). */
  sameForBoth?: Record<string, boolean>;
}

export interface DecorEventMapEntry {
  id: string;
  name: string;
  order: number;
  isLocked?: boolean;
  splitGroupId?: string;
  splitSide?: PartnerSlot;
  notes: string;
  linksById: Record<string, string>;
  videoLinksById?: Record<string, string>;
  imagesById: Record<string, string>;
  deleted?: boolean;
  updatedAt?: string;
  updatedBy?: PartnerSlot;
}

export interface FieldEditMeta {
  updatedAt: string;
  updatedBy: PartnerSlot;
  updatedByUid?: string;
}

export interface PartnerProgressEntry {
  done: boolean;
  doneAt?: string;
  answeredCount: number;
  lastStep?: number;
}

export interface PartnerProgressMap {
  partnerA: PartnerProgressEntry;
  partnerB: PartnerProgressEntry;
}

export type EmailDeliveryKind = "studio" | "couple";
export type EmailDeliveryStatus =
  | "sent"
  | "delivered"
  | "bounced"
  | "failed"
  | "skipped";

export interface EmailDeliveryRecord {
  kind: EmailDeliveryKind;
  recipient: string;
  status: EmailDeliveryStatus;
  attemptedAt: string;
  attempts: number;
  httpStatus?: number;
  messageId?: string;
  error?: string;
  runId: string;
  deliveryEventAt?: string;
  bounceType?: string;
}

export interface EmailWarningClearAudit {
  submissionId: string;
  clearedAt: string;
  clearedByEmail?: string;
  clearedBy?: string;
  clearedReasons?: string[];
  displayId?: string;
  note?: string;
}

export interface AdminMetaRecord {
  privateNotes?: string;
  status?: SubmissionStatus;
  emailDelivery?: EmailDeliveryRecord[];
  emailWarningClearedAt?: string;
  emailWarningClearedByEmail?: string;
  emailWarningClearedBy?: string;
  emailWarningClearAudit?: EmailWarningClearAudit[];
  updatedAt: string;
  updatedByEmail?: string;
}

export type VendorKey =
  | "weddingDecorator"
  | "weddingPlanner"
  | "makeupArtist"
  | "dj"
  | "florist"
  | "draper"
  | "hairStylist"
  | "socialMediaTeam"
  | "caterers"
  | "band";

export interface VendorFormEntry {
  businessName?: string;
  instagramUrl?: string;
  contactNumber?: string;
  notApplicable?: boolean;
}

export interface QuestionnaireAnswers {
  partner1: string;
  partner2: string;
  /** Explicit role assignments; absent records retain legacy partner-order behavior. */
  partnerRoles?: PartnerRoleAssignments;
  /** Custom labels are required only for partners whose role is Other. */
  partnerRoleLabels?: PartnerRoleLabels;
  weddingDate?: string;
  phone?: string;
  email?: string;
  /** Optional per-partner receipts collected when a person edits the existing email field in separate mode. */
  partnerEmails?: Partial<Record<PartnerSlot, string>>;
  couplePhotoUrl?: string;
  coupleAddress?: string;
  partnerInstagrams?: { partnerA?: string; partnerB?: string };
  q1_calls: { aCallsB: string; bCallsA: string };
  q2_workPassion: { partnerA: string; partnerB: string };
  q3_firstMeet: string;
  q4_firstImpression: { partnerA: string; partnerB: string };
  q5_threeWords: [string, string, string];
  q6_activities: { selected: string[]; other: string };
  q7_loveMost: { partnerA: string; partnerB: string };
  q8_funnyStory: string;
  q9_proposal: { choice: "story" | "na" | ""; story: string };
  q10_people: {
    familyMembers: FamilyMember[];
    treePhotoUrl?: string;
    treeNotes: string;
    brideSide?: FamilySideData;
    groomSide?: FamilySideData;
  };
  q11_filmFeel: { selected: string[]; other: string };
  q12_references: {

    links: string[];
    videoLinks?: string[];
    images: string[];
    notes: string;
  };
  wardrobe?: {
    bride: WardrobeSideData;
    groom: WardrobeSideData;
  };
  wardrobeEvents?: WardrobeEventDetails[];
  weddingOutfits?: {
    links: string[];
    images: string[];
    notes: string;
  };
  decorEvents?: DecorEventBoard[];
  decorEventsMap?: Record<string, DecorEventMapEntry>;
  decorMoodBoard?: {
    links: string[];
    images: string[];
    notes: string;
  };
  q13_tone: { selected: string[]; other: string };
  q14_moments: { selected: string[]; other: string };
  q15_captureAvoid: { definitelyCapture: string; pleaseAvoid: string };
  q15_avoidShooting?: string;
  filmSongPreferences?: string;
  vendorForm?: Partial<Record<VendorKey, VendorFormEntry>>;
  q16_nonNegotiables: string;
  q17_emotional: string;
  q18_cameraVersatility: string;
  choosingOaks?: string;
  q19_whatMattersMost?: { selected: string[]; other: string };
  q20_guidanceComfort: string;
  q21_comfortTips: { selected: string[]; notes: string };
  q22_futureFeeling: string;
  primaryContact?: {
    role: "Bride" | "Groom" | "Someone else" | "";
    side?: "Bride's side" | "Groom's side" | "";
    designation?: string;
    gender?: "Man" | "Woman" | "";
    name: string;
    phone: string;
  };
  loveStoryNarrative?: string;
  q23_oneLastThing: { notes: string; images: string[] };
  /** Additive split-mode overlay for per-person answers (optional; absent on legacy records). */
  fillMode?: FillMode;
  partnerAnswers?: PartnerAnswersMap;
  fieldMeta?: Record<string, FieldEditMeta>;
  /** Stamped on new drafts; absent on older records, which keep the older (lighter) rules. */
  requirementsVersion?: number;
  /** Content version keeps retired answers available without showing retired questions in new flows. */
  questionnaireVersion?: number;
  /** Stamped on new drafts to enable photo send-gating; absent on older drafts/submissions. */
  photoSendGate?: boolean;
}

export type SubmissionStatus = "new" | "reviewed" | "shared";

export type PhotoRecordStatus = "uploaded" | "pending" | "lost" | "failed";

export interface PhotoStatusTarget {
  stepNumber: number;
  kind: string;
  side?: "bride" | "groom";
  memberId?: string;
  photoId?: string;
  eventId?: string;
  partnerSlot?: PartnerSlot;
  photoIndex?: number;
}

export interface PhotoStatusEntry {
  id: string;
  category: string;
  label?: string;
  status: PhotoRecordStatus;
  target?: PhotoStatusTarget;
  storagePath?: string;
  errorCode?: string;
  errorReason?: string;
  errorMessage?: string;
  attempts?: number;
  fileSizeBytes?: number;
  contentType?: string;
  updatedAt: string;
}

export type SubmissionDeliveryState =
  | "draft"
  | "submitted"
  | "photos_pending"
  | "needs_attention";

export type AutoSaveStatus = "idle" | "saving" | "saved" | "retrying";

export interface DraftRecord {
  id: string; // resumeToken (unguessable 192-bit doc ID)
  submissionId: string;
  ownerUid: string;
  participantUids?: string[];
  status: "draft" | "submitted";
  fillMode?: FillMode;
  partnerProgress?: PartnerProgressMap;
  fieldMeta?: Record<string, FieldEditMeta>;
  linkLocked?: boolean;
  revoked?: boolean;
  /** Firestore Timestamp (enforced server-side by request.time < linkExpiresAt) or ISO string in tests. */
  linkExpiresAt?: unknown;
  linkExpiresAtIso?: string;
  linkExpiryPolicyVersion?: number;
  currentStep: number;
  furthestStep: number;
  partner1: string;
  partner2: string;
  weddingDate: string;
  phone: string;
  email: string;
  answers: QuestionnaireAnswers;
  photoStatuses?: Record<string, PhotoStatusEntry>;
  answeredCount?: number;
  mandatoryRemaining?: number;
  createdAt: string;
  updatedAt: string;
  submittedAt?: string;
}

export interface SubmissionErrorRecord {
  id: string;
  step: string;
  question?: string;
  errorCode: string;
  message: string;
  connectionType?: string;
  deviceBrowser: string;
  timestamp: string;
  photoCount: number;
  submissionId: string;
  ownerUid?: string | null;
  attempts?: number;
  fileSizeBytes?: number;
  contentType?: string;
}

export interface OrphanedStorageFolder {
  folderName: string;
  fullPath: string;
  photoPaths: string[];
  estimatedDate?: string;
}

export type ChecklistItemStatus = "got_it" | "missed";

export type ChecklistEventKey = "sangeet" | "wedding" | "reception";

export interface EventSubmissionRecord {
  eventId: string;
  eventName: string;
  isCustom: boolean;
  submittedBy: string;
  submittedByEmail?: string;
  submissionDate: string;
  submissionTime: string;
  submittedAt: string;
  items: Record<string, ChecklistItemStatus>;
  fileDetails: FileDetailEntry[];
  productionManagersSnapshot?: string[];
}

export interface EventChecklistState {
  items: Record<string, ChecklistItemStatus>;
  fileDetails?: FileDetailEntry[];
  submitted?: boolean;
  submission?: EventSubmissionRecord;
  updatedAt?: string;
  updatedBy?: string;
}

export interface CustomProductionEvent {
  id: string;
  name: string;
  isCustom: true;
  items: Record<string, ChecklistItemStatus>;
  fileDetails: FileDetailEntry[];
  submitted: boolean;
  submission?: EventSubmissionRecord;
  createdAt: string;
  createdBy?: string;
  updatedAt: string;
  updatedBy?: string;
}

export type CrewFileRole =
  | "Photographer"
  | "Videographer"
  | "Drone"
  | "Editor"
  | "Custom";

export type FileSizeUnit = "GB" | "TB";

export type CameraStarredStatus = "Starred" | "Not Starred";

export interface FileDetailEntry {
  id: string;
  memberName: string;
  role: CrewFileRole;
  customRole?: string;
  cameraStarredStatus?: CameraStarredStatus;
  fileSize: number;
  sizeUnit: FileSizeUnit;
  fileCount: number;
  driveName?: string;
  updatedAt: string;
}

export interface ProductionChecklistData {
  items: Record<string, ChecklistItemStatus>;
  events?: Partial<Record<ChecklistEventKey, EventChecklistState>>;
  customEvents?: Record<string, CustomProductionEvent>;
  productionManagers?: string[];
  fileDetails?: FileDetailEntry[];
  updatedAt?: string;
  updatedBy?: string;
}

export interface SubmissionRecord {
  id: string;
  sequenceNumber?: number;
  displayId?: string; // e.g. "#001" (may be empty if counter transaction failed)
  submittedAt: string; // ISO string
  updatedAt?: string;
  status?: SubmissionStatus;
  ownerUid?: string;
  participantUids?: string[];
  resumeToken?: string;
  linkLocked?: boolean;
  fillMode?: FillMode;
  partnerProgress?: PartnerProgressMap;
  submittedIncompletePartner?: string | null;
  /** e.g. "Waiting for Leo: 3 more VIP people with photos, wardrobe photos" (early-sent couples only). */
  missingSummary?: string | null;
  emailNotificationStatus?: "sent" | "failed";
  emailNotificationUpdatedAt?: string;
  emailNotificationPartnerSlot?: PartnerSlot;
  emailDelivery?: EmailDeliveryRecord[];
  emailWarningClearedAt?: string;
  emailWarningClearedByEmail?: string;
  emailWarningClearedBy?: string;
  finalized?: boolean;
  submissionState?: SubmissionDeliveryState;
  photoStatuses?: Record<string, PhotoStatusEntry>;
  pendingPhotoCount?: number;
  recoveredFromStorage?: boolean;
  recoveredFromDraft?: boolean;
  /** Server timestamp written when the admin converts a draft into a submission. */
  recoveredAt?: unknown;
  /** Neutral completeness note for drafts recovered before completion (e.g. "Incomplete: 3 of 24 steps answered"). */
  recoveryCompletenessNote?: string;
  /** Original draft updatedAt timestamp preserved when recovered. */
  draftUpdatedAt?: string;
  partner1: string;
  partner2: string;
  weddingDate: string;
  phone: string;
  email: string;
  answers: QuestionnaireAnswers;
  coupleLetter?: string;
  editorialBrief?: string;
  interviewQuestions?: string;
  cheatSheet?: string;
  privateNotes?: string;
  productionChecklist?: ProductionChecklistData;
}

export interface QuestionMeta {
  number: number;
  chapter: number;
  chapterTitle: string;
  title: string;
  helperText: string;
  isVoiceEnabled?: boolean;
}

export interface ChapterMeta {
  chapter: number;
  title: string;
  subtitle: string;
  questionsRange: string;
  startQuestionNumber: number;
}


import type { FamilyMember } from "../types/questionnaire.ts";

export type MoodboardSection = "cover" | "decor" | "wardrobe" | "inspiration" | "family";
export interface MoodboardImage {
  id: string;
  src: string;
  label: string;
  /** True only for media uploaded by an admin for this moodboard. */
  adminUploaded?: boolean;
}
export interface MoodboardVideo {
  id: string;
  label: string;
  sourceType: "link" | "upload";
  /** External share URL, or the private Storage path for an uploaded MP4. */
  src: string;
  /** Poster image path/URL rendered in the preview and static exports. */
  posterSrc?: string;
  adminUploaded?: boolean;
  posterAdminUploaded?: boolean;
}
export interface MoodboardPerson extends FamilyMember {
  group: "Parents" | "Grandparents" | "Siblings" | "Family & friends" | "Relationship not specified";
}
export interface MoodboardPage {
  id: string;
  kind: "cover" | "divider" | "gallery" | "details" | "family";
  section: MoodboardSection;
  title: string;
  subtitle: string;
  /** Root page ID and display order for pages created to continue a full visual page. */
  continuationOf?: string;
  continuationIndex?: number;
  images: MoodboardImage[];
  videos: MoodboardVideo[];
  lines: string[];
  links: string[];
  /** Display fragments for unusually long links; hyperlinks still point to the full submitted URL. */
  linkLabels?: string[];
  people: MoodboardPerson[];
  subject?: string;
  side?: "bride" | "groom" | "shared";
  roleLabel?: string;
  group?: string;
}
export interface MoodboardDocument {
  title: string;
  filename: string;
  pages: MoodboardPage[];
  imageCount: number;
  videoCount: number;
  personCount: number;
}

export type MoodboardCorrectionScope = "global" | "moodboard";
export type MoodboardEditValue = string | boolean | number | string[];
export type MoodboardEditTarget = "person" | "page" | "image" | "order";

/** An active overlay; the couple's stored answers are never mutated. */
export interface MoodboardEditPatch {
  key: string;
  target: MoodboardEditTarget;
  entityId: string;
  pageId?: string;
  field: string;
  scope: MoodboardCorrectionScope;
  /** Raw couple value at the time the admin first made this correction. */
  sourceValue: MoodboardEditValue;
  value: MoodboardEditValue;
}

export interface MoodboardEditState {
  schemaVersion: 1;
  revision: number;
  patches: MoodboardEditPatch[];
  derivedTextOverrides?: {
    cheatSheet?: string;
    editorialBrief?: string;
  };
  /** Admin-only moodboard snapshot. Submitted answers remain the reset source. */
  workingDocument?: MoodboardDocument | null;
  updatedAt?: string;
  updatedByUid?: string;
  updatedByEmail?: string;
}

export interface MoodboardEditAuditEntry {
  action: "edit" | "restore" | "reset" | "conflict-resolution";
  patchKey?: string;
  target?: MoodboardEditTarget;
  entityId?: string;
  pageId?: string;
  field?: string;
  scope?: MoodboardCorrectionScope;
  originalValue?: MoodboardEditValue;
  previousValue?: MoodboardEditValue;
  newValue?: MoodboardEditValue;
  resolution?: "keep-admin-edit" | "use-couple-value";
  changedAt: string;
  changedByUid: string;
  changedByEmail?: string;
}

/** Shared 1440×810 scene for the live SVG preview, vector PDF and editable PPTX. */
export interface SceneBox { x: number; y: number; w: number; h: number }
export interface SceneText extends SceneBox {
  type: "text"; text: string; size: number; color: string;
  font?: "serif" | "sans"; align?: "left" | "center" | "right";
  bold?: boolean; href?: string;
}
export interface SceneImage extends SceneBox {
  type: "image"; src: string; label: string; href?: string; isVideo?: boolean;
}
export interface SceneRect extends SceneBox { type: "rect"; fill: string; stroke?: string; radius?: number }
export interface SceneLine { type: "line"; x: number; y: number; x2: number; y2: number; color: string; width: number }
export type SceneElement = SceneText | SceneImage | SceneRect | SceneLine;
export interface MoodboardScene { width: 1440; height: 810; background: string; elements: SceneElement[] }

/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from "react";
import {
  Camera,
  Check,
  CloudCheck,
  ImagePlus,
  Loader2,
  Plus,
  RotateCcw,
  Star,
  Upload,
  User,
  X,
} from "lucide-react";
import type {
  FamilyMember,
  FamilySideData,
  FillMode,
  PartnerRoleAssignments,
  PartnerSlot,
  QuestionnaireAnswers,
  SideFamilyPhoto,
} from "../types/questionnaire.ts";
import {
  isSupportedPhotoFile,
  TOO_LARGE_PHOTO_ERROR,
  validatePhotoFileWithDetails,
} from "../utils/imageCompressor.ts";
import {
  getPhotoPreviewSrc,
  isPendingPhotoToken,
  removeBackgroundPhotoEntry,
  retryBackgroundPhotoUpload,
  startBackgroundPhotoUpload,
  usePhotoIndexedDbUnavailable,
  usePhotoUploadStatus,
} from "../lib/photoUploadManager.ts";
import { logSubmissionError } from "../lib/errorLogger.ts";
import { toPlainPhotoFailureReason } from "../utils/photoIssues.ts";
import { getGroupedQ10People } from "../utils/familyPeople.ts";
import { getPartnerRoleLabel } from "../utils/partnerRoles.ts";
import { MIN_VIP_PER_SIDE } from "../config/questionnaireRequirements.ts";
import { checkVipSide, isVipMemberComplete } from "../utils/requirements.ts";
import { VoiceTextarea } from "./VoiceTextarea.tsx";

export interface FamilyTreeFocusTarget {
  side?: "bride" | "groom";
  kind?: "q10_vip" | "q10_side_photo" | "q10_legacy_tree";
  memberId?: string;
  photoId?: string;
  nonce: number;
}

interface FamilyTreeBuilderProps {
  partner1: string;
  partner2: string;
  partnerRoles?: PartnerRoleAssignments;
  partnerRoleLabels?: QuestionnaireAnswers["partnerRoleLabels"];
  value: QuestionnaireAnswers["q10_people"];
  onChange: (next: QuestionnaireAnswers["q10_people"]) => void;
  splitModeEnabled?: boolean;
  fillMode?: FillMode;
  activePartner?: PartnerSlot;
  /** Require 5 saved people with photos per side; Separate shows only your own side. */
  requireMinimums?: boolean;
  /** Optional deep-link target from ReviewScreen to scroll & highlight a specific person or photo. */
  focusTarget?: FamilyTreeFocusTarget | null;
}

const RELATIONSHIP_OPTIONS = [
  "Mother",
  "Father",
  "Sibling",
  "Grandparent",
  "Uncle or Aunt",
  "Cousin",
  "Close friend",
  "Other",
] as const;

const MAX_PHOTOS_PER_SIDE = 12;

type SideTabKey = "vip" | "tree" | "notes";

export const FamilyTreeBuilder: React.FC<FamilyTreeBuilderProps> = ({
  partner1,
  partner2,
  partnerRoles,
  partnerRoleLabels,
  value,
  onChange,
  splitModeEnabled = false,
  fillMode = "together",
  activePartner = "partnerA",
  requireMinimums = false,
  focusTarget = null,
}) => {
  const grouped = getGroupedQ10People(value);
  const asAnswers = {
    partner1,
    partner2,
    q10_people: value,
  } as unknown as QuestionnaireAnswers;
  const brideCheck = checkVipSide(asAnswers, "partnerA");
  const groomCheck = checkVipSide(asAnswers, "partnerB");
  const partnerARole = getPartnerRoleLabel({ partnerRoles, partnerRoleLabels }, "partnerA");
  const partnerBRole = getPartnerRoleLabel({ partnerRoles, partnerRoleLabels }, "partnerB");
  const isSeparate = splitModeEnabled && fillMode === "separate";
  const showBride = !(requireMinimums && isSeparate && activePartner === "partnerB");
  const showGroom = !(requireMinimums && isSeparate && activePartner === "partnerA");
  const brideDone = requireMinimums ? brideCheck.complete : grouped.hasBrideEntry;
  const groomDone = requireMinimums ? groomCheck.complete : grouped.hasGroomEntry;
  const brideLabel =
    splitModeEnabled && partner1?.trim()
      ? `${partner1.trim()}'s Side · ${partnerARole}'s Side`
      : `${partnerARole}'s Side`;
  const groomLabel =
    splitModeEnabled && partner2?.trim()
      ? `${partner2.trim()}'s Side · ${partnerBRole}'s Side`
      : `${partnerBRole}'s Side`;
  const isSeparatePartnerB =
    splitModeEnabled && fillMode === "separate" && activePartner === "partnerB";

  const updateSideData = (
    side: "bride" | "groom",
    updater: (current: FamilySideData) => FamilySideData
  ) => {
    const currentSide: FamilySideData =
      side === "bride"
        ? {
            photos: grouped.bride.photos,
            notes: grouped.bride.notes,
          }
        : {
            photos: grouped.groom.photos,
            notes: grouped.groom.notes,
          };

    const updated = updater(currentSide);
    onChange({
      ...value,
      ...(side === "bride" ? { brideSide: updated } : { groomSide: updated }),
    });
  };

  const handleAddMember = (member: FamilyMember) => {
    onChange({
      ...value,
      familyMembers: [...(value.familyMembers || []), member],
    });
  };

  const handleUpdateMember = (id: string, patch: Partial<FamilyMember>) => {
    onChange({
      ...value,
      familyMembers: (value.familyMembers || []).map((m) =>
        m.id === id ? { ...m, ...patch } : m
      ),
    });
  };

  const handleRemoveMember = (id: string) => {
    onChange({
      ...value,
      familyMembers: (value.familyMembers || []).filter((m) => m.id !== id),
    });
  };

  const handleMoveLegacyPhotoToSide = (side: "bride" | "groom") => {
    if (!grouped.legacyTreePhotoUrl) return;
    const migratedPhoto: SideFamilyPhoto = {
      id: `migrated_tree_${Date.now()}`,
      url: grouped.legacyTreePhotoUrl,
      caption: "Family tree sketch",
      mustCapture: false,
    };
    const currentSide: FamilySideData =
      side === "bride"
        ? { photos: grouped.bride.photos, notes: grouped.bride.notes }
        : { photos: grouped.groom.photos, notes: grouped.groom.notes };

    onChange({
      ...value,
      treePhotoUrl: undefined,
      ...(side === "bride"
        ? {
            brideSide: {
              ...currentSide,
              photos: [...currentSide.photos, migratedPhoto],
            },
          }
        : {
            groomSide: {
              ...currentSide,
              photos: [...currentSide.photos, migratedPhoto],
            },
          }),
    });
  };

  const handleAssignSharedMember = (memberId: string, side: "bride" | "groom") => {
    onChange({
      ...value,
      familyMembers: (value.familyMembers || []).map((m) =>
        m.id === memberId ? { ...m, side } : m
      ),
    });
  };

  return (
    <div className="w-full space-y-5">
      {/* Clean unboxed readiness bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E8E8E8] text-xs text-[#5F5F5F]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {showBride && (
          <span className="inline-flex items-center gap-1.5 font-medium text-[#1A1A1A]">
            {brideDone ? (
              <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
            ) : (
              <span className="w-1.5 h-1.5 rounded-full bg-[#B08D57]" aria-hidden="true" />
            )}
            <span>
              {brideLabel}:{" "}
              <span className={brideDone ? "text-emerald-800 font-semibold" : "text-[#8C7043]"}>
                {requireMinimums ? brideCheck.progress : brideDone ? "Added" : "Required"}
              </span>
            </span>
          </span>
          )}
          {showBride && showGroom && (
            <span aria-hidden="true" className="text-[#CCCCCC]">
              ·
            </span>
          )}
          {showGroom && (
          <span className="inline-flex items-center gap-1.5 font-medium text-[#1A1A1A]">
            {groomDone ? (
              <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
            ) : (
              <span className="w-1.5 h-1.5 rounded-full bg-[#B08D57]" aria-hidden="true" />
            )}
            <span>
              {groomLabel}:{" "}
              <span className={groomDone ? "text-emerald-800 font-semibold" : "text-[#8C7043]"}>
                {requireMinimums ? groomCheck.progress : groomDone ? "Added" : "Required"}
              </span>
            </span>
          </span>
          )}
        </div>
        <span className="tabular-nums text-[#7A756D]">
          {grouped.totalMembers} VIP {grouped.totalMembers === 1 ? "person" : "people"} ·{" "}
          {grouped.bride.photos.length + grouped.groom.photos.length} tree photos
        </span>
      </div>

      {/* Legacy fallback notice only when older draft data exists */}
      {(grouped.legacyTreePhotoUrl ||
        grouped.sharedMembers.length > 0 ||
        grouped.legacyTreeNotes) && (
        <div className="p-4 rounded-2xl border border-[#E8DFD3] bg-[#FAF8F5] space-y-3">
          <p className="text-xs font-medium text-[#4A453E]">
            Previously saved items from an earlier draft
          </p>

          {grouped.legacyTreePhotoUrl && (
            <div className="flex flex-wrap items-center gap-3">
              <img
                src={grouped.legacyTreePhotoUrl}
                alt="Saved family tree"
                className="w-16 h-12 object-cover rounded-lg border border-[#E8E8E8]"
              />
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-[#5F5F5F]">Move tree photo to:</span>
                <button
                  type="button"
                  onClick={() => handleMoveLegacyPhotoToSide("bride")}
                  className="px-3 py-1.5 rounded-lg border border-[#E8E8E8] bg-white hover:border-[#1A1A1A] text-[#1A1A1A] font-medium whitespace-nowrap cursor-pointer"
                >
                  {partnerARole}&apos;s Side
                </button>
                <button
                  type="button"
                  onClick={() => handleMoveLegacyPhotoToSide("groom")}
                  className="px-3 py-1.5 rounded-lg border border-[#E8E8E8] bg-white hover:border-[#1A1A1A] text-[#1A1A1A] font-medium whitespace-nowrap cursor-pointer"
                >
                  {partnerBRole}&apos;s Side
                </button>
              </div>
            </div>
          )}

          {grouped.sharedMembers.length > 0 && (
            <div className="space-y-1.5">
              {grouped.sharedMembers.map((m) => (
                <div
                  key={m.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-xs bg-white px-3 py-2 rounded-xl border border-[#E8E8E8]"
                >
                  <span className="font-medium text-[#1A1A1A]">
                    {m.name} ({m.relationship})
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleAssignSharedMember(m.id, "bride")}
                      className="px-2.5 py-1 rounded-lg border border-[#E8E8E8] hover:border-[#1A1A1A] text-[#1A1A1A] cursor-pointer whitespace-nowrap"
                    >
                      Move to {partnerARole}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAssignSharedMember(m.id, "groom")}
                      className="px-2.5 py-1 rounded-lg border border-[#E8E8E8] hover:border-[#1A1A1A] text-[#1A1A1A] cursor-pointer whitespace-nowrap"
                    >
                      Move to {partnerBRole}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {grouped.legacyTreeNotes && (
            <p className="text-xs text-[#5F5F5F] leading-relaxed">
              Saved note: {grouped.legacyTreeNotes}
            </p>
          )}
        </div>
      )}

      {/* Side-by-side on desktop (lg:grid-cols-2), stacked on mobile — active partner's side surfaces first in Separate mode */}
      <div
        className={`grid grid-cols-1 ${
          showBride && showGroom ? "lg:grid-cols-2" : ""
        } gap-5 items-start`}
      >
        {showBride && (
        <div className={isSeparatePartnerB ? "order-2 lg:order-1" : "order-1"}>
          <FamilySideSection
            side="bride"
            title={brideLabel}
            roleLabel={`${partnerARole}'s Side`}
            subtitle={`Add at least ${MIN_VIP_PER_SIDE} important people for ${brideLabel.toLowerCase()}. Each needs a name, a relationship and a photo. Tree uploads and notes are optional extras.`}
            photos={grouped.bride.photos}
            members={grouped.bride.members}
            notes={grouped.bride.notes}
            isComplete={brideDone}
            requireMinimums={requireMinimums}
            progressText={brideCheck.progress}
            onPhotosChange={(photos) =>
              updateSideData("bride", (curr) => ({ ...curr, photos }))
            }
            onNotesChange={(notes) =>
              updateSideData("bride", (curr) => ({ ...curr, notes }))
            }
            onAddMember={handleAddMember}
            onUpdateMember={handleUpdateMember}
            onRemoveMember={handleRemoveMember}
            focusTarget={
              focusTarget && (!focusTarget.side || focusTarget.side === "bride")
                ? focusTarget
                : null
            }
          />
        </div>
        )}

        {showGroom && (
        <div className={isSeparatePartnerB ? "order-1 lg:order-2" : "order-2"}>
          <FamilySideSection
            side="groom"
            title={groomLabel}
            roleLabel={`${partnerBRole}'s Side`}
            subtitle={`Add at least ${MIN_VIP_PER_SIDE} important people for ${groomLabel.toLowerCase()}. Each needs a name, a relationship and a photo. Tree uploads and notes are optional extras.`}
            photos={grouped.groom.photos}
            members={grouped.groom.members}
            notes={grouped.groom.notes}
            isComplete={groomDone}
            requireMinimums={requireMinimums}
            progressText={groomCheck.progress}
            onPhotosChange={(photos) =>
              updateSideData("groom", (curr) => ({ ...curr, photos }))
            }
            onNotesChange={(notes) =>
              updateSideData("groom", (curr) => ({ ...curr, notes }))
            }
            onAddMember={handleAddMember}
            onUpdateMember={handleUpdateMember}
            onRemoveMember={handleRemoveMember}
            focusTarget={
              focusTarget && (!focusTarget.side || focusTarget.side === "groom")
                ? focusTarget
                : null
            }
          />
        </div>
        )}
      </div>
    </div>
  );
};

const VipPhotoAvatar: React.FC<{
  photoUrl: string | undefined;
  name: string;
  onRetryFailed?: (message: string) => void;
}> = ({ photoUrl, name, onRetryFailed }) => {
  const uploadEntry = usePhotoUploadStatus(photoUrl);
  const previewSrc = getPhotoPreviewSrc(photoUrl);
  const isLost = Boolean(photoUrl && isPendingPhotoToken(photoUrl) && !uploadEntry);
  const isFailed = uploadEntry?.status === "error" || isLost;
  const isRenderable =
    Boolean(previewSrc) &&
    (previewSrc!.startsWith("blob:") ||
      previewSrc!.startsWith("http://") ||
      previewSrc!.startsWith("https://") ||
      previewSrc!.startsWith("data:image/"));

  if (!photoUrl) {
    return (
      <div className="w-11 h-11 rounded-full bg-[#FAF8F5] border border-[#E8E8E8] flex items-center justify-center text-[#5F5F5F] shrink-0">
        <User className="w-4 h-4" />
      </div>
    );
  }

  return (
    <div className="relative w-11 h-11 rounded-full shrink-0">
      {isRenderable ? (
        <img
          src={previewSrc}
          alt={name}
          referrerPolicy="no-referrer"
          className={`w-11 h-11 rounded-full object-cover ${
            isFailed ? "border-2 border-red-500" : "border border-[#E8E8E8]"
          }`}
        />
      ) : (
        <div
          className={`w-11 h-11 rounded-full bg-[#FAF8F5] flex items-center justify-center ${
            isFailed
              ? "border-2 border-red-500 text-red-600"
              : "border border-[#E8E8E8] text-[#B08D57]"
          }`}
        >
          <CloudCheck className="w-4 h-4" />
        </div>
      )}

      {uploadEntry?.status === "uploading" && (
        <span
          title={`Uploading ${uploadEntry.progress}%`}
          className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-[#1A1A1A] text-white flex items-center justify-center border border-white"
        >
          <Loader2 className="w-3 h-3 animate-spin text-[#E5C687]" />
        </span>
      )}

      {uploadEntry?.status === "error" && (
        <button
          type="button"
          onClick={() => {
            void retryBackgroundPhotoUpload(photoUrl).catch(() => {
              onRetryFailed?.(
                "Retry didn't succeed. Please check your connection, try again, or replace this photo."
              );
            });
          }}
          title="Try again"
          aria-label={`Try again uploading photo for ${name}`}
          className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center border border-white cursor-pointer"
        >
          <RotateCcw className="w-2.5 h-2.5" />
        </button>
      )}
    </div>
  );
};

const VipMemberRow: React.FC<{
  member: FamilyMember;
  isHighlighted: boolean;
  onReplacePhoto: () => void;
  onRemovePhoto: () => void;
  onRemoveMember: () => void;
  onRetryFailed: (message: string) => void;
}> = ({
  member: m,
  isHighlighted,
  onReplacePhoto,
  onRemovePhoto,
  onRemoveMember,
  onRetryFailed,
}) => {
  const uploadEntry = usePhotoUploadStatus(m.photoUrl);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [retrying, setRetrying] = useState(false);

  const isLost = Boolean(m.photoUrl && isPendingPhotoToken(m.photoUrl) && !uploadEntry);
  const isFailed = uploadEntry?.status === "error" || isLost;

  useEffect(() => {
    if (isHighlighted && rowRef.current) {
      rowRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [isHighlighted]);

  const handleRetry = async () => {
    if (!m.photoUrl) return;
    setRetrying(true);
    try {
      await retryBackgroundPhotoUpload(m.photoUrl);
    } catch {
      onRetryFailed(
        "Retry didn't succeed. Please check your connection, try again, or replace this photo."
      );
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div
      ref={rowRef}
      className={`flex items-center justify-between gap-3 p-3 bg-white rounded-2xl transition-all ${
        isFailed
          ? "border-2 border-red-500 ring-2 ring-red-100"
          : isHighlighted
            ? "border-2 border-[#B08D57] ring-2 ring-[#B08D57]/30"
            : "border border-[#E8E8E8]"
      }`}
    >
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <VipPhotoAvatar
          photoUrl={m.photoUrl}
          name={m.name}
          onRetryFailed={onRetryFailed}
        />

        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-semibold text-[#1A1A1A] truncate">
              {m.name}
            </span>
            {m.mustCapture && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FAF7F2] border border-[#E8DFD3] text-[10px] font-semibold uppercase tracking-wider text-[#8C7043] shrink-0">
                <Star className="w-2.5 h-2.5 fill-[#B08D57] text-[#B08D57]" />
                <span>Must Capture</span>
              </span>
            )}
          </div>
          <div className="text-xs text-[#5F5F5F]">{m.relationship}</div>

          {isFailed && (
            <p className="text-[11px] font-medium text-red-700 leading-snug pt-0.5">
              {isLost
                ? "This photo needs to be added again."
                : toPlainPhotoFailureReason(uploadEntry)}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px]">
            {isFailed && !isLost && (
              <>
                <button
                  type="button"
                  disabled={retrying}
                  onClick={() => void handleRetry()}
                  className="inline-flex items-center gap-1 text-red-700 hover:text-red-900 font-semibold cursor-pointer disabled:opacity-60"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>{retrying ? "Retrying…" : "Try again"}</span>
                </button>
                <span aria-hidden="true" className="text-[#CCCCCC]">
                  ·
                </span>
              </>
            )}
            <button
              type="button"
              onClick={onReplacePhoto}
              className="inline-flex items-center gap-1 text-[#8C7043] hover:text-[#1A1A1A] font-medium cursor-pointer"
            >
              <Camera className="w-3 h-3" />
              <span>
                {isFailed ? "Replace" : m.photoUrl ? "Change photo" : "Add photo"}
              </span>
            </button>
            {m.photoUrl && (
              <>
                <span aria-hidden="true" className="text-[#CCCCCC]">
                  ·
                </span>
                <button
                  type="button"
                  onClick={onRemovePhoto}
                  className="text-[#7A756D] hover:text-red-700 cursor-pointer"
                >
                  Remove
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={onRemoveMember}
        className="min-w-[40px] min-h-[40px] flex items-center justify-center text-[#7A756D] hover:text-[#1A1A1A] rounded-xl hover:bg-[#FAF8F5] cursor-pointer shrink-0"
        aria-label={`Remove ${m.name}`}
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
};

const TreePhotoCard: React.FC<{
  photo: SideFamilyPhoto;
  index: number;
  title: string;
  isHighlighted?: boolean;
  onToggleMustCapture: (id: string) => void;
  onRemove: (id: string) => void;
  onReplace: (id: string) => void;
  onRetryFailed: (message: string) => void;
  onCaptionChange: (id: string, caption: string) => void;
}> = ({
  photo,
  index,
  title,
  isHighlighted = false,
  onToggleMustCapture,
  onRemove,
  onReplace,
  onRetryFailed,
  onCaptionChange,
}) => {
  const uploadEntry = usePhotoUploadStatus(photo.url);
  const previewSrc = getPhotoPreviewSrc(photo.url);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [retrying, setRetrying] = useState(false);

  const isLost = isPendingPhotoToken(photo.url) && !uploadEntry;
  const isFailed = uploadEntry?.status === "error" || isLost;

  useEffect(() => {
    if (isHighlighted && cardRef.current) {
      cardRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [isHighlighted]);

  const isRenderable =
    Boolean(previewSrc) &&
    (previewSrc!.startsWith("blob:") ||
      previewSrc!.startsWith("http://") ||
      previewSrc!.startsWith("https://") ||
      previewSrc!.startsWith("data:image/"));

  const handleRetry = async () => {
    setRetrying(true);
    try {
      await retryBackgroundPhotoUpload(photo.url);
    } catch {
      onRetryFailed(
        "Retry didn't succeed. Please check your connection, try again, or replace this photo."
      );
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div
      ref={cardRef}
      className={`bg-white rounded-xl overflow-hidden flex flex-col transition-all ${
        isFailed
          ? "border-2 border-red-500 ring-2 ring-red-200"
          : isHighlighted
            ? "border-2 border-[#B08D57] ring-2 ring-[#B08D57]/35"
            : "border border-[#E8E8E8]"
      }`}
    >
      <div className="relative aspect-4/3 bg-[#F5F2ED]">
        {isRenderable ? (
          <img
            src={previewSrc}
            alt={photo.caption?.trim() || `${title} tree photo ${index + 1}`}
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-[#6B655D] px-2 text-center">
            <CloudCheck className="w-5 h-5 text-[#B08D57]" />
            <span className="text-[11px] font-medium">
              Saved photo {index + 1}
            </span>
          </div>
        )}

        <button
          type="button"
          onClick={() => onToggleMustCapture(photo.id)}
          title={
            photo.mustCapture ? "Marked as Must Capture" : "Mark as Must Capture"
          }
          aria-label={
            photo.mustCapture
              ? `Unmark must capture for photo ${index + 1}`
              : `Mark photo ${index + 1} as must capture`
          }
          className={`absolute top-2 left-2 min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
            photo.mustCapture
              ? "bg-[#1A1A1A] text-white"
              : "bg-white/90 text-[#4A453E] hover:bg-white border border-[#E8E8E8]"
          }`}
        >
          <Star
            className={`w-3 h-3 ${
              photo.mustCapture
                ? "fill-[#B08D57] text-[#B08D57]"
                : "text-[#8C7043]"
            }`}
          />
          <span>{photo.mustCapture ? "Must capture" : "Star"}</span>
        </button>

        <button
          type="button"
          onClick={() => onRemove(photo.id)}
          className="absolute top-2 right-2 w-8 h-8 rounded-full bg-[#1A1A1A]/85 text-white hover:bg-[#1A1A1A] flex items-center justify-center transition-colors cursor-pointer"
          aria-label={`Remove ${title} photo ${index + 1}`}
        >
          <X className="w-4 h-4" />
        </button>

        {uploadEntry?.status === "uploading" && (
          <div className="absolute inset-x-0 bottom-0 bg-[#1A1A1A]/75 text-white px-2.5 py-1.5 space-y-1">
            <div className="flex items-center justify-between text-[11px] font-medium tabular-nums">
              <span className="flex items-center gap-1">
                <Loader2 className="w-3 h-3 animate-spin text-[#E5C687]" />
                <span>Uploading</span>
              </span>
              <span>{uploadEntry.progress}%</span>
            </div>
            <div className="w-full h-1 bg-white/25 rounded-full overflow-hidden">
              <div
                className="h-full bg-[#B08D57] transition-all duration-200"
                style={{ width: `${Math.max(8, uploadEntry.progress)}%` }}
              />
            </div>
          </div>
        )}

        {isFailed && (
          <div className="absolute inset-0 bg-red-950/85 text-white p-2.5 flex flex-col items-center justify-center gap-1.5 text-center">
            <span className="text-[11px] font-medium leading-tight line-clamp-2">
              {isLost
                ? "This photo needs to be added again."
                : toPlainPhotoFailureReason(uploadEntry)}
            </span>
            <div className="flex flex-wrap items-center justify-center gap-1">
              {!isLost && (
                <button
                  type="button"
                  disabled={retrying}
                  onClick={() => void handleRetry()}
                  className="px-2.5 py-1 rounded-md bg-white text-[#1A1A1A] text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-60"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>{retrying ? "Retrying…" : "Try again"}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onReplace(photo.id)}
                className="px-2.5 py-1 rounded-md bg-[#FAF8F5] text-[#1A1A1A] text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <Upload className="w-3 h-3" />
                <span>Replace</span>
              </button>
              <button
                type="button"
                onClick={() => onRemove(photo.id)}
                className="px-2 py-1 rounded-md bg-red-600 text-white text-[11px] font-semibold shrink-0 cursor-pointer"
              >
                Remove
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="p-2.5 border-t border-[#E8E8E8]">
        <input
          type="text"
          value={photo.caption || ""}
          onChange={(e) => onCaptionChange(photo.id, e.target.value)}
          placeholder="Optional label (e.g. Maternal family tree)"
          aria-label={`Name or caption for ${title} photo ${index + 1}`}
          className="w-full px-3 py-2 text-sm text-[#1A1A1A] placeholder:text-[#7A756D]/70 bg-[#FAF8F5] border border-[#E8E8E8] rounded-lg focus:outline-hidden focus:border-[#1A1A1A] min-h-[40px]"
        />
      </div>
    </div>
  );
};

interface FamilySideSectionProps {
  side: "bride" | "groom";
  roleLabel: string;
  title: string;
  subtitle: string;
  photos: SideFamilyPhoto[];
  members: FamilyMember[];
  notes: string;
  isComplete: boolean;
  requireMinimums?: boolean;
  progressText?: string | null;
  onPhotosChange: (photos: SideFamilyPhoto[]) => void;
  onNotesChange: (notes: string) => void;
  onAddMember: (member: FamilyMember) => void;
  onUpdateMember: (id: string, patch: Partial<FamilyMember>) => void;
  onRemoveMember: (id: string) => void;
  focusTarget?: FamilyTreeFocusTarget | null;
}

const FamilySideSection: React.FC<FamilySideSectionProps> = ({
  side,
  roleLabel,
  title,
  subtitle,
  photos,
  members,
  notes,
  isComplete,
  requireMinimums = false,
  progressText = null,
  onPhotosChange,
  onNotesChange,
  onAddMember,
  onUpdateMember,
  onRemoveMember,
  focusTarget = null,
}) => {
  const [activeTab, setActiveTab] = useState<SideTabKey>("vip");
  const [isAddFormOpen, setIsAddFormOpen] = useState(true);
  const idbUnavailable = usePhotoIndexedDbUnavailable();

  useEffect(() => {
    if (!focusTarget) return;
    if (focusTarget.kind === "q10_side_photo") {
      setActiveTab("tree");
    } else if (focusTarget.kind === "q10_vip") {
      setActiveTab("vip");
    }
  }, [focusTarget?.kind, focusTarget?.memberId, focusTarget?.photoId, focusTarget?.nonce]);

  // Add Important Person form state
  const [vipName, setVipName] = useState("");
  const [vipRelationship, setVipRelationship] = useState<string>("Mother");
  const [vipMustCapture, setVipMustCapture] = useState(false);
  const [vipPhotoUrl, setVipPhotoUrl] = useState<string | undefined>(undefined);
  const [vipPhotoProcessing, setVipPhotoProcessing] = useState(false);
  const [vipPhotoError, setVipPhotoError] = useState<string | null>(null);
  const [vipDragOver, setVipDragOver] = useState(false);
  const vipFileInputRef = useRef<HTMLInputElement | null>(null);

  // Saved-person photo replacement state
  const replacePhotoInputRef = useRef<HTMLInputElement | null>(null);
  const [replacingMemberId, setReplacingMemberId] = useState<string | null>(null);

  // Upload Tree state
  const treeFileInputRef = useRef<HTMLInputElement | null>(null);
  const replaceTreePhotoInputRef = useRef<HTMLInputElement | null>(null);
  const [replacingTreePhotoId, setReplacingTreePhotoId] = useState<string | null>(null);
  const [treeProcessing, setTreeProcessing] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [treeDragOver, setTreeDragOver] = useState(false);
  const latestPhotosRef = useRef(photos);
  latestPhotosRef.current = photos;

  const vipUploadEntry = usePhotoUploadStatus(vipPhotoUrl);

  const logRejectedFile = (category: string, reasonCode: string) => {
    void logSubmissionError({
      step: `photo_reject_${category}`,
      error: { code: reasonCode, message: reasonCode },
      photoCount: members.filter((m) => Boolean(m.photoUrl)).length + photos.length,
    });
  };

  const resetVipForm = () => {
    setVipName("");
    setVipRelationship("Mother");
    setVipMustCapture(false);
    setVipPhotoUrl(undefined);
    setVipPhotoError(null);
    if (vipFileInputRef.current) vipFileInputRef.current.value = "";
  };

  const processVipPhotoFile = async (fileList: FileList | File[]) => {
    const file = Array.from(fileList)[0];
    if (!file) return;

    const check = validatePhotoFileWithDetails(file);
    if (!check.ok) {
      setVipPhotoError(check.message);
      logRejectedFile(`${side}_vip`, check.reasonCode);
      return;
    }

    setVipPhotoError(null);
    setVipPhotoProcessing(true);
    try {
      const storagePath = await startBackgroundPhotoUpload(file, `${side}_vip`);
      if (vipPhotoUrl) {
        removeBackgroundPhotoEntry(vipPhotoUrl);
      }
      setVipPhotoUrl(storagePath);
    } catch (err) {
      setVipPhotoError(
        err instanceof Error ? err.message : TOO_LARGE_PHOTO_ERROR
      );
    } finally {
      setVipPhotoProcessing(false);
    }
  };

  const handleVipPhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      void processVipPhotoFile(e.target.files);
    }
    if (vipFileInputRef.current) vipFileInputRef.current.value = "";
  };

  const handleSaveVip = () => {
    if (!vipName.trim() || vipPhotoProcessing) return;
    if (requireMinimums && !vipPhotoUrl) return;
    onAddMember({
      id: `${side}_vip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: vipName.trim(),
      relationship: vipRelationship,
      side,
      mustCapture: vipMustCapture,
      ...(vipPhotoUrl ? { photoUrl: vipPhotoUrl } : {}),
    });
    resetVipForm();
  };

  const handleCancelVip = () => {
    if (vipPhotoUrl) {
      removeBackgroundPhotoEntry(vipPhotoUrl);
    }
    resetVipForm();
    setIsAddFormOpen(false);
  };

  const handleTriggerReplaceMemberPhoto = (memberId: string) => {
    setReplacingMemberId(memberId);
    replacePhotoInputRef.current?.click();
  };

  const handleMemberPhotoReplaceSelect = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const targetId = replacingMemberId;
    const file = e.target.files?.[0];
    if (replacePhotoInputRef.current) replacePhotoInputRef.current.value = "";
    setReplacingMemberId(null);
    if (!targetId || !file) return;

    const check = validatePhotoFileWithDetails(file);
    if (!check.ok) {
      setVipPhotoError(check.message);
      logRejectedFile(`${side}_vip`, check.reasonCode);
      return;
    }

    setVipPhotoError(null);
    try {
      const oldMember = members.find((m) => m.id === targetId);
      const storagePath = await startBackgroundPhotoUpload(file, `${side}_vip`);
      if (oldMember?.photoUrl) {
        removeBackgroundPhotoEntry(oldMember.photoUrl);
      }
      onUpdateMember(targetId, { photoUrl: storagePath });
    } catch (err) {
      setVipPhotoError(
        err instanceof Error ? err.message : TOO_LARGE_PHOTO_ERROR
      );
    }
  };

  const handleTriggerReplaceTreePhoto = (photoId: string) => {
    setReplacingTreePhotoId(photoId);
    replaceTreePhotoInputRef.current?.click();
  };

  const handleTreePhotoReplaceSelect = (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const targetId = replacingTreePhotoId;
    const file = e.target.files?.[0];
    if (replaceTreePhotoInputRef.current) replaceTreePhotoInputRef.current.value = "";
    setReplacingTreePhotoId(null);
    if (!targetId || !file) return;

    const check = validatePhotoFileWithDetails(file);
    if (!check.ok) {
      setTreeError(check.message);
      logRejectedFile(`${side}_family`, check.reasonCode);
      return;
    }

    const oldPhoto = latestPhotosRef.current.find((p) => p.id === targetId);
    const newToken = startBackgroundPhotoUpload(file, `${side}_family`);
    if (oldPhoto?.url) {
      removeBackgroundPhotoEntry(oldPhoto.url);
    }
    onPhotosChange(
      latestPhotosRef.current.map((p) =>
        p.id === targetId ? { ...p, url: newToken } : p
      )
    );
    setTreeError(null);
  };

  const processTreeFiles = async (fileList: FileList | File[]) => {
    const candidateFiles = Array.from(fileList);
    if (candidateFiles.length === 0) return;

    const remainingSlots = Math.max(0, MAX_PHOTOS_PER_SIDE - latestPhotosRef.current.length);
    if (remainingSlots === 0) return;

    const validSizedFiles: File[] = [];
    let firstError: string | null = null;
    for (const file of candidateFiles) {
      const check = validatePhotoFileWithDetails(file);
      if (!check.ok) {
        if (!firstError) firstError = check.message;
        logRejectedFile(`${side}_family`, check.reasonCode);
        continue;
      }
      validSizedFiles.push(file);
    }

    const filesToProcess = validSizedFiles.slice(0, remainingSlots);
    if (filesToProcess.length === 0) {
      if (firstError) setTreeError(firstError);
      return;
    }

    setTreeProcessing(true);
    try {
      const results = await Promise.allSettled(
        filesToProcess.map((file) =>
          startBackgroundPhotoUpload(file, `${side}_family`)
        )
      );

      const baseTime = Date.now();
      const newItems: SideFamilyPhoto[] = [];
      let idxCounter = 0;
      for (const res of results) {
        if (res.status === "fulfilled") {
          newItems.push({
            id: `${side}_photo_${baseTime}_${idxCounter++}_${Math.random().toString(36).slice(2, 6)}`,
            url: res.value,
            caption: "",
            mustCapture: false,
          });
        } else if (!firstError) {
          firstError =
            res.reason instanceof Error ? res.reason.message : TOO_LARGE_PHOTO_ERROR;
        }
      }

      if (newItems.length > 0) {
        onPhotosChange([...latestPhotosRef.current, ...newItems]);
      }
      if (firstError) {
        setTreeError(firstError);
      }
    } finally {
      setTreeProcessing(false);
    }
  };

  const handleTreeFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      void processTreeFiles(e.target.files);
    }
    if (treeFileInputRef.current) treeFileInputRef.current.value = "";
  };

  // Focus-scoped paste so pasting targets only this side's active tab
  const handleCardPaste = (e: React.ClipboardEvent<HTMLElement>) => {
    if (e.clipboardData?.files && e.clipboardData.files.length > 0) {
      const hasImages = Array.from(e.clipboardData.files).some((f) =>
        isSupportedPhotoFile(f)
      );
      if (!hasImages) return;

      if (activeTab === "vip" && isAddFormOpen) {
        e.preventDefault();
        void processVipPhotoFile(e.clipboardData.files);
      } else if (activeTab === "tree") {
        e.preventDefault();
        void processTreeFiles(e.clipboardData.files);
      }
    }
  };

  const handleCaptionChange = (photoId: string, caption: string) => {
    onPhotosChange(
      photos.map((p) => (p.id === photoId ? { ...p, caption } : p))
    );
  };

  const handleTogglePhotoMustCapture = (photoId: string) => {
    onPhotosChange(
      photos.map((p) =>
        p.id === photoId ? { ...p, mustCapture: !p.mustCapture } : p
      )
    );
  };

  const handleRemovePhoto = (photoId: string) => {
    const target = photos.find((p) => p.id === photoId);
    if (target?.url) {
      removeBackgroundPhotoEntry(target.url);
    }
    onPhotosChange(photos.filter((p) => p.id !== photoId));
  };

  const sideCountSummary = [
    members.length > 0 ? `${members.length} VIP` : null,
    photos.length > 0 ? `${photos.length} ${photos.length === 1 ? "tree photo" : "tree photos"}` : null,
    notes.trim() ? "notes added" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <section
      onPaste={handleCardPaste}
      aria-label={title}
      className="bg-[#FAF8F5] border border-[#E8E8E8] rounded-2xl p-4 sm:p-6 space-y-4"
    >
      {/* Card Header */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-cormorant text-2xl font-semibold text-[#1A1A1A] leading-tight">
            {title} <span className="text-[#B08D57]">*</span>
          </h3>
          <span className="text-xs font-medium text-[#7A756D] tabular-nums whitespace-nowrap shrink-0">
            {requireMinimums
              ? progressText
              : isComplete
              ? sideCountSummary || "Ready"
              : "Add at least 1"}
          </span>
        </div>
        <p className="text-xs sm:text-sm text-[#5F5F5F] leading-relaxed">
          {subtitle}
        </p>
      </div>

      {/* Single Segmented Tab Switcher (always visible at top of side panel) */}
      <div
        role="tablist"
        aria-label={`${title} input method`}
        className="grid grid-cols-3 gap-1 p-1 bg-[#F2EFE9] border border-[#E8E8E8] rounded-2xl"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "vip"}
          onClick={() => setActiveTab("vip")}
          className={`min-h-[42px] px-2 py-2 rounded-xl text-xs sm:text-sm transition-all cursor-pointer whitespace-nowrap truncate ${
            activeTab === "vip"
              ? "bg-white text-[#1A1A1A] font-semibold shadow-2xs"
              : "text-[#5F5F5F] hover:text-[#1A1A1A] font-medium"
          }`}
        >
          VIP List ({members.length})
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "tree"}
          onClick={() => setActiveTab("tree")}
          className={`min-h-[42px] px-2 py-2 rounded-xl text-xs sm:text-sm transition-all cursor-pointer whitespace-nowrap truncate ${
            activeTab === "tree"
              ? "bg-white text-[#1A1A1A] font-semibold shadow-2xs"
              : "text-[#5F5F5F] hover:text-[#1A1A1A] font-medium"
          }`}
        >
          Upload Tree{photos.length > 0 ? ` (${photos.length})` : ""}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "notes"}
          onClick={() => setActiveTab("notes")}
          className={`min-h-[42px] px-2 py-2 rounded-xl text-xs sm:text-sm transition-all cursor-pointer whitespace-nowrap truncate ${
            activeTab === "notes"
              ? "bg-white text-[#1A1A1A] font-semibold shadow-2xs"
              : "text-[#5F5F5F] hover:text-[#1A1A1A] font-medium"
          }`}
        >
          Write it out
        </button>
      </div>

      {/* Hidden input for replacing an existing VIP member's photo */}
      <input
        ref={replacePhotoInputRef}
        type="file"
        accept="image/*,.heic,.heif"
        onChange={handleMemberPhotoReplaceSelect}
        className="hidden"
      />

      {/* TAB 1: VIP LIST (Default) */}
      {activeTab === "vip" && (
        <div role="tabpanel" className="space-y-4">
          {isAddFormOpen ? (
            <div className="bg-white border border-[#E8E8E8] rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-cormorant text-xl font-semibold text-[#1A1A1A]">
                  Add Important Person
                </h4>
                <button
                  type="button"
                  onClick={handleCancelVip}
                  className="p-1.5 text-[#7A756D] hover:text-[#1A1A1A] rounded-lg cursor-pointer"
                  aria-label="Close Add Important Person form"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Name field */}
              <div className="space-y-1.5">
                <label
                  htmlFor={`vip-name-${side}`}
                  className="block text-xs font-medium text-[#5F5F5F]"
                >
                  Name
                </label>
                <input
                  id={`vip-name-${side}`}
                  type="text"
                  value={vipName}
                  onChange={(e) => setVipName(e.target.value)}
                  placeholder="e.g. Grandma Rose, Ananya, Uncle..."
                  className="w-full px-3.5 py-2.5 text-sm sm:text-base text-[#1A1A1A] placeholder:text-[#7A756D]/70 bg-[#FAF8F5] border border-[#E8E8E8] rounded-xl focus:outline-hidden focus:border-[#1A1A1A] min-h-[46px]"
                />
              </div>

              {/* Relationship chips (single select) */}
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-[#5F5F5F]">
                  Relationship
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {RELATIONSHIP_OPTIONS.map((rel) => (
                    <button
                      key={rel}
                      type="button"
                      onClick={() => setVipRelationship(rel)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors cursor-pointer min-h-[36px] ${
                        vipRelationship === rel
                          ? "bg-[#1A1A1A] text-white"
                          : "bg-[#FAF8F5] text-[#1A1A1A] border border-[#E8E8E8] hover:border-[#1A1A1A]/40"
                      }`}
                    >
                      {rel}
                    </button>
                  ))}
                </div>
              </div>

              {/* Must Capture Checkbox Row */}
              <label className="flex items-center justify-between gap-2 px-3.5 py-3 bg-[#FAF8F5] border border-[#E8E8E8] rounded-xl cursor-pointer min-h-[46px]">
                <span className="flex items-center gap-2 text-xs sm:text-sm font-medium text-[#1A1A1A]">
                  <Star className="w-4 h-4 text-[#B08D57] shrink-0" />
                  <span>Must capture, no matter what</span>
                </span>
                <input
                  type="checkbox"
                  checked={vipMustCapture}
                  onChange={(e) => setVipMustCapture(e.target.checked)}
                  className="w-4 h-4 accent-[#1A1A1A] cursor-pointer"
                />
              </label>

              {/* Optional Reference Photo Upload */}
              <div className="space-y-2">
                <span className="block text-xs sm:text-sm text-[#5F5F5F]">
                  {requireMinimums
                    ? "Required photo of this person (helps us recognise them in the crowd)"
                    : "Optional reference photo (helps us recognise them in the crowd)"}
                </span>

                {vipPhotoError && (
                  <div
                    role="alert"
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-amber-200 bg-amber-50 text-xs text-amber-900"
                  >
                    <span>{vipPhotoError}</span>
                    <button
                      type="button"
                      onClick={() => setVipPhotoError(null)}
                      aria-label="Dismiss photo message"
                      className="p-0.5 text-amber-800 hover:text-amber-950 shrink-0 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <input
                  ref={vipFileInputRef}
                  type="file"
                  accept="image/*,.heic,.heif"
                  onChange={handleVipPhotoSelect}
                  className="hidden"
                  id={`vip-photo-input-${side}`}
                />

                {vipPhotoUrl ? (
                  <div className="flex items-center gap-3 p-3 rounded-xl border border-[#E8E8E8] bg-[#FAF8F5]">
                    {(() => {
                      const vipPreview = getPhotoPreviewSrc(vipPhotoUrl);
                      const canShowImg =
                        Boolean(vipPreview) &&
                        (vipPreview!.startsWith("blob:") ||
                          vipPreview!.startsWith("http") ||
                          vipPreview!.startsWith("data:image/"));
                      return canShowImg ? (
                        <img
                          src={vipPreview}
                          alt={vipName.trim() || "VIP preview"}
                          className="w-16 h-16 rounded-xl object-cover border border-[#E8E8E8] shrink-0"
                        />
                      ) : (
                        <div className="w-16 h-16 rounded-xl bg-white border border-[#E8E8E8] flex items-center justify-center text-[#B08D57] shrink-0">
                          <CloudCheck className="w-5 h-5" />
                        </div>
                      );
                    })()}
                    <div className="flex-1 min-w-0 space-y-1.5">
                      <p className="text-xs font-medium text-[#1A1A1A] truncate">
                        {vipUploadEntry?.status === "uploading"
                          ? `Uploading photo (${vipUploadEntry.progress}%)`
                          : vipUploadEntry?.status === "error"
                          ? vipUploadEntry.error || "Upload paused"
                          : "Reference photo ready"}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        {vipUploadEntry?.status === "error" && (
                          <button
                            type="button"
                            onClick={() => {
                              void retryBackgroundPhotoUpload(vipPhotoUrl).catch(() => {});
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-[#1A1A1A] text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Retry</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => vipFileInputRef.current?.click()}
                          className="px-2.5 py-1.5 rounded-lg border border-[#E8E8E8] bg-white hover:border-[#1A1A1A]/40 text-xs font-medium text-[#1A1A1A] cursor-pointer"
                        >
                          Replace photo
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            removeBackgroundPhotoEntry(vipPhotoUrl);
                            setVipPhotoUrl(undefined);
                            if (vipFileInputRef.current) vipFileInputRef.current.value = "";
                          }}
                          className="px-2.5 py-1.5 rounded-lg border border-[#E8E8E8] bg-white hover:border-red-300 text-xs font-medium text-[#5F5F5F] hover:text-red-700 cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setVipDragOver(true);
                    }}
                    onDragLeave={() => setVipDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setVipDragOver(false);
                      if (e.dataTransfer.files) {
                        void processVipPhotoFile(e.dataTransfer.files);
                      }
                    }}
                    className={`border-2 border-dashed rounded-2xl p-3.5 text-center transition-colors ${
                      vipDragOver
                        ? "border-[#1A1A1A] bg-[#FAF8F5]"
                        : "border-[#E0DBD2] hover:border-[#B08D57] bg-white"
                    }`}
                  >
                    <button
                      type="button"
                      disabled={vipPhotoProcessing}
                      onClick={() => vipFileInputRef.current?.click()}
                      className="w-full min-h-[48px] flex items-center justify-center gap-2.5 px-3 py-2.5 rounded-xl bg-[#FAF8F5] hover:bg-[#F2ECE1] text-[#1A1A1A] text-sm font-medium transition-colors cursor-pointer"
                    >
                      {vipPhotoProcessing ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin text-[#B08D57]" />
                          <span>Preparing photo...</span>
                        </>
                      ) : (
                        <>
                          <ImagePlus className="w-4 h-4 text-[#B08D57] shrink-0" />
                          <span>Add a photo of this person</span>
                        </>
                      )}
                    </button>
                    <span className="block text-[11px] text-[#7A756D] mt-1.5">
                      Gallery, camera, drag-and-drop or paste · up to 15 MB (JPEG, PNG, WebP, HEIC)
                    </span>
                  </div>
                )}
              </div>

              {requireMinimums && (
                <p
                  className="text-xs text-[#8C7043] font-medium"
                  data-testid="vip-save-reason"
                  role="status"
                >
                  {!vipName.trim()
                    ? "Add a name, a relationship and a photo to save this person."
                    : vipPhotoProcessing
                    ? "Adding photo…"
                    : !vipPhotoUrl
                    ? "Add a photo to save this person."
                    : "Ready to save."}
                </p>
              )}

              {/* Cancel & Save Person Buttons */}
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={handleCancelVip}
                  className="min-h-[46px] py-2.5 px-4 rounded-xl border border-[#E8E8E8] bg-white hover:bg-[#FAF8F5] text-sm font-medium text-[#4A453E] transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    !vipName.trim() ||
                    vipPhotoProcessing ||
                    (requireMinimums && !vipPhotoUrl)
                  }
                  onClick={handleSaveVip}
                  className="min-h-[46px] py-2.5 px-4 rounded-xl bg-[#1A1A1A] hover:bg-[#333333] disabled:bg-[#9E9E9E] disabled:cursor-not-allowed text-white text-sm font-medium transition-colors cursor-pointer"
                >
                  Save Person
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setIsAddFormOpen(true)}
              className="w-full min-h-[48px] px-4 py-3 rounded-2xl border border-dashed border-[#D5CEC2] bg-white hover:border-[#B08D57] text-sm font-medium text-[#1A1A1A] flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4 text-[#B08D57]" />
              <span>Add Important Person</span>
            </button>
          )}

          {/* Added People List */}
          {members.length > 0 && (
            <div className="space-y-2.5 pt-1">
              <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#5F5F5F] tabular-nums">
                {roleLabel} ({members.length})
                {requireMinimums &&
                  members.some((m) => !isVipMemberComplete(m)) &&
                  ` · ${members.filter((m) => !isVipMemberComplete(m)).length} without a photo (doesn't count yet)`}
              </div>
              <div className="space-y-2">
                {members.map((m) => (
                  <VipMemberRow
                    key={m.id}
                    member={m}
                    isHighlighted={Boolean(
                      focusTarget?.kind === "q10_vip" &&
                        focusTarget.memberId === m.id &&
                        focusTarget.nonce
                    )}
                    onReplacePhoto={() => handleTriggerReplaceMemberPhoto(m.id)}
                    onRemovePhoto={() => {
                      if (m.photoUrl) {
                        removeBackgroundPhotoEntry(m.photoUrl);
                      }
                      onUpdateMember(m.id, { photoUrl: undefined });
                    }}
                    onRemoveMember={() => {
                      if (m.photoUrl) {
                        removeBackgroundPhotoEntry(m.photoUrl);
                      }
                      onRemoveMember(m.id);
                    }}
                    onRetryFailed={(msg) => setVipPhotoError(msg)}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: UPLOAD TREE */}
      {activeTab === "tree" && (
        <div role="tabpanel" className="space-y-4">
          {treeError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border border-amber-200 bg-amber-50 text-xs sm:text-sm text-amber-900"
            >
              <span>{treeError}</span>
              <button
                type="button"
                onClick={() => setTreeError(null)}
                aria-label="Dismiss photo message"
                className="p-1 text-amber-800 hover:text-amber-950 shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {photos.length < MAX_PHOTOS_PER_SIDE && (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setTreeDragOver(true);
              }}
              onDragLeave={() => setTreeDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setTreeDragOver(false);
                if (e.dataTransfer.files) {
                  void processTreeFiles(e.dataTransfer.files);
                }
              }}
              className={`border-2 border-dashed rounded-2xl p-4 text-center transition-colors ${
                treeDragOver
                  ? "border-[#1A1A1A] bg-white"
                  : "border-[#DED8CE] hover:border-[#B08D57] bg-white"
              }`}
            >
              <input
                ref={treeFileInputRef}
                type="file"
                accept="image/*,.heic,.heif"
                multiple
                onChange={handleTreeFileSelect}
                className="hidden"
                id={`q10-tree-upload-${side}`}
              />
              <button
                type="button"
                disabled={treeProcessing}
                onClick={() => treeFileInputRef.current?.click()}
                className="w-full min-h-[52px] flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl bg-[#FAF8F5] hover:bg-[#F2ECE1] text-[#1A1A1A] text-sm sm:text-base font-medium transition-colors cursor-pointer"
              >
                {treeProcessing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-[#B08D57]" />
                    <span>Preparing photos...</span>
                  </>
                ) : (
                  <>
                    <ImagePlus className="w-4 h-4 text-[#B08D57] shrink-0" />
                    <span>
                      {photos.length > 0
                        ? `Add more ${title.toLowerCase()} tree photos`
                        : "Upload family tree or group photos"}
                    </span>
                  </>
                )}
              </button>
              <span className="block text-[11px] text-[#7A756D] mt-1.5">
                Select multiple photos · up to 15 MB each (JPEG, PNG, WebP, HEIC · max {MAX_PHOTOS_PER_SIDE})
              </span>
            </div>
          )}

          {/* Hidden replace input for tree photos */}
          <input
            ref={replaceTreePhotoInputRef}
            type="file"
            accept="image/*,.heic,.heif"
            onChange={handleTreePhotoReplaceSelect}
            className="hidden"
          />

          {idbUnavailable && photos.some((p) => isPendingPhotoToken(p.url)) && (
            <div className="px-3.5 py-2 rounded-xl border border-[#E8DFD3] bg-[#FAF8F5] text-xs text-[#5C492A]">
              Please keep this page open until your photos finish uploading.
            </div>
          )}

          {photos.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {photos.map((photo, idx) => (
                <TreePhotoCard
                  key={photo.id}
                  photo={photo}
                  index={idx}
                  title={title}
                  isHighlighted={Boolean(
                    focusTarget?.kind === "q10_side_photo" &&
                      focusTarget.photoId === photo.id &&
                      focusTarget.nonce
                  )}
                  onToggleMustCapture={handleTogglePhotoMustCapture}
                  onRemove={handleRemovePhoto}
                  onReplace={handleTriggerReplaceTreePhoto}
                  onRetryFailed={(msg) => setTreeError(msg)}
                  onCaptionChange={handleCaptionChange}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: WRITE IT OUT */}
      {activeTab === "notes" && (
        <div role="tabpanel" className="bg-white border border-[#E8E8E8] rounded-2xl p-4 space-y-2">
          <span className="block text-xs font-medium text-[#5F5F5F]">
            Describe {title.toLowerCase()} family &amp; VIPs in words (names, seating, mobility)
          </span>
          <VoiceTextarea
            value={notes}
            onChange={onNotesChange}
            placeholder="e.g. Maternal grandmother in front row, cousins flying in from London..."
            rows={5}
            isVoiceEnabled={true}
          />
        </div>
      )}
    </section>
  );
};

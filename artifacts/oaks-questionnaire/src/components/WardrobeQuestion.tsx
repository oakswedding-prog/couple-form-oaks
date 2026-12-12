/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from "react";
import { Check, Link as LinkIcon, X } from "lucide-react";
import type {
  FillMode,
  PartnerRoleAssignments,
  PartnerSlot,
  QuestionnaireAnswers,
  WardrobeSideData,
} from "../types/questionnaire.ts";
import {
  getWardrobePhotoEvents,
  getWardrobeEventPhotos,
  getGroupedWardrobe,
  hasWardrobeSideContent,
  reconcileWardrobePhotoEvents,
  type WardrobeSideKey,
  withWardrobePhotoEvents,
} from "../utils/wardrobe.ts";
import { getPartnerRoleLabel } from "../utils/partnerRoles.ts";
import {
  MIN_WARDROBE_LINKS,
  MIN_WARDROBE_PHOTOS,
} from "../config/questionnaireRequirements.ts";
import {
  countRequirementPhotos,
  countValidWebLinks,
} from "../utils/requirements.ts";
import { INVALID_WEB_LINK_MESSAGE, normalizeWebUrl } from "../utils/webLinks.ts";
import { ImageUploader } from "./ImageUploader.tsx";
import { VoiceTextarea } from "./VoiceTextarea.tsx";
import { VideoLinksEditor } from "./VideoLinksEditor.tsx";

interface WardrobeQuestionProps {
  wardrobe: QuestionnaireAnswers["wardrobe"];
  legacyWeddingOutfits?: QuestionnaireAnswers["weddingOutfits"];
  onChange: (nextWardrobe: {
    bride: WardrobeSideData;
    groom: WardrobeSideData;
  }) => void;
  onClearLegacy?: () => void;
  partner1?: string;
  partner2?: string;
  partnerRoles?: PartnerRoleAssignments;
  partnerRoleLabels?: QuestionnaireAnswers["partnerRoleLabels"];
  splitModeEnabled?: boolean;
  fillMode?: FillMode;
  activePartner?: PartnerSlot;
  /** New drafts: links + photos are required (minimums) and the partner's tab is locked in Separate mode. */
  requireMinimums?: boolean;
  /** Version 3: link validation, upload-aware counts, and optional notes. */
  updatedRequirements?: boolean;
  /** Optional deep-link target from ReviewScreen to open a specific side tab & highlight a photo. */
  focusTarget?: { side?: "bride" | "groom"; photoValue?: string; nonce: number } | null;
  /** Phase 2 (v3): outfit photos are uploaded per event in WardrobeEventQuestion instead. */
  hidePhotoUploader?: boolean;
  wardrobeEvents?: QuestionnaireAnswers["wardrobeEvents"];
}

export const WardrobeQuestion: React.FC<WardrobeQuestionProps> = ({
  wardrobe,
  legacyWeddingOutfits,
  onChange,
  onClearLegacy,
  partner1,
  partner2,
  partnerRoles,
  partnerRoleLabels,
  splitModeEnabled = false,
  fillMode = "together",
  activePartner = "partnerA",
  requireMinimums = false,
  updatedRequirements = false,
  focusTarget = null,
  hidePhotoUploader = false,
  wardrobeEvents = [],
}) => {
  const [activeTab, setActiveTab] = useState<WardrobeSideKey>(() =>
    splitModeEnabled && fillMode === "separate" && activePartner === "partnerB"
      ? "groom"
      : "bride"
  );

  useEffect(() => {
    if (splitModeEnabled && fillMode === "separate") {
      setActiveTab(activePartner === "partnerB" ? "groom" : "bride");
    }
  }, [splitModeEnabled, fillMode, activePartner]);

  useEffect(() => {
    if (focusTarget?.side) {
      setActiveTab(focusTarget.side);
    }
  }, [focusTarget?.side, focusTarget?.nonce]);

  const partnerARole = getPartnerRoleLabel({ partnerRoles, partnerRoleLabels }, "partnerA");
  const partnerBRole = getPartnerRoleLabel({ partnerRoles, partnerRoleLabels }, "partnerB");
  const brideTabLabel =
    splitModeEnabled && partner1?.trim()
      ? `${partner1.trim()}'s Wardrobe · ${partnerARole}`
      : partnerARole;
  const groomTabLabel =
    splitModeEnabled && partner2?.trim()
      ? `${partner2.trim()}'s Wardrobe · ${partnerBRole}`
      : partnerBRole;
  const bridePossessive =
    splitModeEnabled && partner1?.trim() ? `${partner1.trim()}'s` : `${partnerARole}'s`;
  const groomPossessive =
    splitModeEnabled && partner2?.trim() ? `${partner2.trim()}'s` : `${partnerBRole}'s`;

  const [linkDraftBySide, setLinkDraftBySide] = useState<
    Record<WardrobeSideKey, string>
  >({
    bride: "",
    groom: "",
  });
  const [linkErrorBySide, setLinkErrorBySide] = useState<
    Partial<Record<WardrobeSideKey, string>>
  >({});

  const grouped = getGroupedWardrobe({
    wardrobe,
    weddingOutfits: legacyWeddingOutfits,
  });

  const currentBride = grouped.bride;
  const currentGroom = grouped.groom;
  const activeSideData = activeTab === "bride" ? currentBride : currentGroom;
  const activeLinkInput = linkDraftBySide[activeTab];

  const updateActiveSide = (
    updater: (current: WardrobeSideData) => WardrobeSideData
  ) => {
    const nextBride =
      activeTab === "bride" ? updater(currentBride) : currentBride;
    const nextGroom =
      activeTab === "groom" ? updater(currentGroom) : currentGroom;
    onChange({
      bride: nextBride,
      groom: nextGroom,
    });
  };

  const handleAddLink = () => {
    const clean = activeLinkInput.trim();
    if (!clean) return;
    const normalized = updatedRequirements ? normalizeWebUrl(clean) : clean;
    if (!normalized) {
      setLinkErrorBySide((prev) => ({
        ...prev,
        [activeTab]: INVALID_WEB_LINK_MESSAGE,
      }));
      return;
    }
    updateActiveSide((curr) => ({
      ...curr,
      links: [...curr.links, normalized],
    }));
    setLinkDraftBySide((prev) => ({
      ...prev,
      [activeTab]: "",
    }));
    setLinkErrorBySide((prev) => ({ ...prev, [activeTab]: undefined }));
  };

  const handleMoveLegacyToSide = (targetSide: WardrobeSideKey) => {
    if (!grouped.legacyShared) return;
    const legacy = grouped.legacyShared;
    const targetCurr = targetSide === "bride" ? currentBride : currentGroom;
    const merged: WardrobeSideData = {
      notes: [targetCurr.notes, legacy.notes].filter((s) => s.trim()).join("\n\n"),
      links: [...targetCurr.links, ...legacy.links],
      videoLinks: [...(targetCurr.videoLinks || []), ...(legacy.videoLinks || [])],
      photos: [...targetCurr.photos, ...legacy.photos],
    };
    const mergedWithEvents = withWardrobePhotoEvents(merged, [
      ...getWardrobePhotoEvents(targetCurr),
      ...getWardrobePhotoEvents(legacy),
    ]);
    onChange({
      bride: targetSide === "bride" ? mergedWithEvents : currentBride,
      groom: targetSide === "groom" ? mergedWithEvents : currentGroom,
    });
    onClearLegacy?.();
    setActiveTab(targetSide);
  };

  const isSeparate = splitModeEnabled && fillMode === "separate";
  const ownTab: WardrobeSideKey = activePartner === "partnerB" ? "groom" : "bride";
  const lockedOtherTab = requireMinimums && isSeparate && activeTab !== ownTab;
  const otherName =
    (activeTab === "bride" ? partner1 : partner2)?.trim() ||
    (activeTab === "bride" ? "Partner 1" : "Partner 2");
  const otherSideData = activeTab === "bride" ? currentBride : currentGroom;
  const wardrobeSideIsComplete = (side: WardrobeSideData) =>
    (updatedRequirements ? countValidWebLinks(side.links) : side.links.length) >=
      MIN_WARDROBE_LINKS &&
     (hidePhotoUploader
       ? wardrobeEvents.length > 0 && wardrobeEvents.every((event) =>
           countRequirementPhotos(getWardrobeEventPhotos(side, event.name)) >= 1)
       : (updatedRequirements
      ? countRequirementPhotos(side.photos)
       : side.photos.length) >= MIN_WARDROBE_PHOTOS) &&
    (updatedRequirements || Boolean(side.notes.trim()));
  const otherSideDone = wardrobeSideIsComplete(otherSideData);
  const brideHasAny = updatedRequirements
    ? wardrobeSideIsComplete(currentBride)
    : hasWardrobeSideContent(currentBride);
  const groomHasAny = updatedRequirements
    ? wardrobeSideIsComplete(currentGroom)
    : hasWardrobeSideContent(currentGroom);
  const activeLinkCount = updatedRequirements
    ? countValidWebLinks(activeSideData.links)
    : activeSideData.links.length;
  const activePhotoCount = updatedRequirements
    ? countRequirementPhotos(activeSideData.photos)
    : activeSideData.photos.length;
  const ownName = activePartner === "partnerA"
    ? partner1?.trim() || "Partner 1"
    : partner2?.trim() || "Partner 2";
  const otherPartnerName = activePartner === "partnerA"
    ? partner2?.trim() || "Partner 2"
    : partner1?.trim() || "Partner 1";

  // Gentle non-blocking hint when one side has content and the other side is still empty
  const nonBlockingEmptyHint =
    brideHasAny && !groomHasAny
      ? `${groomPossessive} side is still empty. You can add it now or later.`
      : groomHasAny && !brideHasAny
      ? `${bridePossessive} side is still empty. You can add it now or later.`
      : null;

  return (
    <div className="space-y-4">
      {/* Short helper line directly under the question description */}
      <p className="text-sm text-[#6B655D] leading-relaxed">
        {updatedRequirements && isSeparate
          ? `This is ${ownName}'s wardrobe. ${otherPartnerName} will add theirs.`
          : updatedRequirements
          ? "Add ideas for both of you. Tap a name to switch."
          : requireMinimums && isSeparate
          ? "Add your own outfit notes, at least one inspiration link and at least three outfit photos. Your partner fills in their own tab."
          : requireMinimums
          ? "Both of you need outfit notes, at least one inspiration link and at least three outfit photos. Tap a name to switch."
      : `Add ideas for both of you. Tap ${partnerARole} or ${partnerBRole} to switch. Either of you can fill in the other's side too.`}
      </p>

      {/* Legacy draft migration banner (only when opening an unsplit older draft) */}
      {grouped.legacyShared && (
        <div className="p-4 rounded-2xl border border-[#E8DFD3] bg-[#FAF8F5] space-y-2.5">
          <p className="text-xs font-medium text-[#4A453E]">
            Previously saved wardrobe notes from an earlier draft
          </p>
          {grouped.legacyShared.notes && (
            <p className="text-xs text-[#5F5F5F] line-clamp-2">
              {grouped.legacyShared.notes}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[#5F5F5F]">Move to:</span>
            <button
              type="button"
              onClick={() => handleMoveLegacyToSide("bride")}
              className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#E8E8E8] bg-white hover:border-[#1A1A1A] text-[#1A1A1A] font-medium cursor-pointer"
            >
              {partnerARole}
            </button>
            <button
              type="button"
              onClick={() => handleMoveLegacyToSide("groom")}
              className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#E8E8E8] bg-white hover:border-[#1A1A1A] text-[#1A1A1A] font-medium cursor-pointer"
            >
              {partnerBRole}
            </button>
          </div>
        </div>
      )}

      {/* Sticky Segmented Tab Switcher (Bride | Groom) pinned under top progress bar */}
      <div className="sticky top-[72px] z-20 -mx-1 px-1 py-1.5 bg-white/95 backdrop-blur-xs">
        <div
          role="tablist"
          aria-label="Wedding wardrobe side"
          className="grid grid-cols-2 gap-1 p-1 bg-[#F2EFE9] border border-[#E8E8E8] rounded-2xl"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "bride"}
            onClick={() => setActiveTab("bride")}
            className={`min-h-[44px] px-4 py-2 rounded-xl text-sm transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === "bride"
                ? "bg-white text-[#1A1A1A] font-semibold shadow-2xs"
                : "text-[#5F5F5F] hover:text-[#1A1A1A] font-medium"
            }`}
          >
            <span>{brideTabLabel}</span>
            {brideHasAny && (
              <Check
                className="w-3.5 h-3.5 text-[#B08D57] shrink-0"
                aria-label={`${brideTabLabel} has entries`}
              />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "groom"}
            onClick={() => setActiveTab("groom")}
            className={`min-h-[44px] px-4 py-2 rounded-xl text-sm transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === "groom"
                ? "bg-white text-[#1A1A1A] font-semibold shadow-2xs"
                : "text-[#5F5F5F] hover:text-[#1A1A1A] font-medium"
            }`}
          >
            <span>{groomTabLabel}</span>
            {groomHasAny && (
              <Check
                className="w-3.5 h-3.5 text-[#B08D57] shrink-0"
                aria-label={`${groomTabLabel} has entries`}
              />
            )}
          </button>
        </div>
      </div>

      {lockedOtherTab && (
        <div
          role="tabpanel"
          data-testid="wardrobe-partner-locked"
          className="p-5 rounded-2xl border border-[#E8DFD3] bg-[#FAF8F5] text-sm text-[#5F5F5F] flex items-center gap-2"
        >
          {otherSideDone ? (
            <>
              <Check className="w-4 h-4 text-[#B08D57] shrink-0" />
              <span>{otherName} has added their wardrobe.</span>
            </>
          ) : (
            <span>{otherName} will fill this in.</span>
          )}
        </div>
      )}

      {/* Active Tab Content: 3 Cards in the exact same order */}
      <div role="tabpanel" className={`space-y-6 ${lockedOtherTab ? "hidden" : ""}`}>
        {/* The 24-question flow collects outfit details per event and does not show a separate notes field. */}
        {!hidePhotoUploader && <div className="p-4 sm:p-5 bg-[#FAFAFA] border border-[#E8E8E8] rounded-2xl space-y-2">
          <label
            htmlFor={`q13-wardrobe-notes-${activeTab}`}
            className="block text-sm font-semibold text-[#1A1A1A]"
          >
            {activeTab === "bride"
              ? `${bridePossessive} outfit details, colours, designers, or styling notes`
              : `${groomPossessive} outfit details, colours, designers, or styling notes`}
            {updatedRequirements && (
              <span className="ml-1 text-xs font-normal text-[#7A756D]">(optional)</span>
            )}
          </label>
          <VoiceTextarea
            id={`q13-wardrobe-notes-${activeTab}`}
            value={activeSideData.notes}
            onChange={(val) =>
              updateActiveSide((curr) => ({
                ...curr,
                notes: val,
              }))
            }
            placeholder={
              activeTab === "bride"
                ? "e.g. Ivory silk saree for the ceremony, custom embroidered lehenga for sangeet, pastel reception gown..."
                : "e.g. Ivory silk sherwani for the ceremony, tailored black bandhgala for reception, pastel kurta for haldi..."
            }
            rows={4}
          />
        </div>}

        {/* Card 2: Reference Links (optional) */}
        <div className="space-y-2 p-4 sm:p-5 bg-[#FAFAFA] border border-[#E8E8E8] rounded-2xl">
          <label
            htmlFor={`q13-wardrobe-link-${activeTab}`}
            className="block text-sm font-semibold text-[#1A1A1A]"
          >
            Designer, Pinterest, or wardrobe inspiration links{" "}
            {requireMinimums
              ? `(required · at least ${MIN_WARDROBE_LINKS})`
              : "(optional)"}
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id={`q13-wardrobe-link-${activeTab}`}
              type={updatedRequirements ? "text" : "url"}
              value={activeLinkInput}
              onChange={(e) => {
                const nextVal = e.target.value;
                setLinkDraftBySide((prev) => ({
                  ...prev,
                  [activeTab]: nextVal,
                }));
                if (linkErrorBySide[activeTab]) {
                  setLinkErrorBySide((prev) => ({ ...prev, [activeTab]: undefined }));
                }
              }}
              placeholder="https://pinterest.com/..."
              className="w-full sm:flex-1 min-w-0 px-4 py-3 text-[16px] sm:text-[18px] bg-white border border-[#E8E8E8] rounded-xl focus:outline-hidden focus:border-[#1A1A1A] min-h-[48px]"
              onKeyDown={(e) => {
                if (e.key === "Enter" && activeLinkInput.trim()) {
                  e.preventDefault();
                  handleAddLink();
                }
              }}
            />
            <button
              type="button"
              onClick={handleAddLink}
              className="w-full sm:w-auto px-5 py-3 bg-[#1A1A1A] text-white rounded-xl text-sm font-medium hover:bg-[#333333] shrink-0 flex items-center justify-center min-h-[48px] transition-colors cursor-pointer whitespace-nowrap"
            >
              + Add link
            </button>
          </div>
          {requireMinimums && (
            <p className="text-xs font-medium text-[#8C7043]" data-testid={`wardrobe-progress-${activeTab}`}>
              {Math.min(activeLinkCount, MIN_WARDROBE_LINKS)} of {MIN_WARDROBE_LINKS} link
              {!hidePhotoUploader && <> · {Math.min(activePhotoCount, MIN_WARDROBE_PHOTOS)} of {MIN_WARDROBE_PHOTOS} photos</>}
            </p>
          )}

          <p
            className={`text-xs sm:text-[13px] leading-relaxed pt-0.5 transition-colors ${
              activeLinkInput.trim()
                ? "text-[#8C7043] font-medium"
                : "text-[#6B655D]"
            }`}
          >
            After pasting a link above, please click{" "}
            <span className="font-semibold text-[#1A1A1A]">+ Add link</span> to
            save it — simply entering it in the box will not add it to your
            response.
          </p>
          {linkErrorBySide[activeTab] && (
            <p className="text-xs text-red-700" role="alert">
              {linkErrorBySide[activeTab]}
            </p>
          )}

          {activeSideData.links.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-2">
              {activeSideData.links.map((link, idx) => (
                <span
                  key={`${link}_${idx}`}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white border border-[#E8E8E8] text-xs text-[#1A1A1A] max-w-full min-w-0"
                >
                  <LinkIcon className="w-3.5 h-3.5 text-[#B08D57] shrink-0" />
                  <span className="truncate">{link}</span>
                  <button
                    type="button"
                    onClick={() =>
                      updateActiveSide((curr) => ({
                        ...curr,
                        links: curr.links.filter((_, i) => i !== idx),
                      }))
                    }
                    className="p-1 hover:text-red-600 cursor-pointer shrink-0"
                    aria-label={`Remove link ${idx + 1}`}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        <VideoLinksEditor
          idPrefix={`q13-${activeTab}`}
          links={activeSideData.videoLinks || []}
          onChange={(videoLinks) =>
            updateActiveSide((curr) => ({ ...curr, videoLinks }))
          }
        />

        {/* Card 3: Upload Outfit Photos (legacy/v2 only; v3 uploads per event below) */}
        {!hidePhotoUploader && (
          <div className="p-4 sm:p-5 bg-[#FAFAFA] border border-[#E8E8E8] rounded-2xl space-y-2">
            <label className="block text-sm font-semibold text-[#1A1A1A]">
              Upload outfit photos, sketches, or styling references{" "}
              {requireMinimums
                ? `(required · at least ${MIN_WARDROBE_PHOTOS} photos · ${Math.min(
                    activePhotoCount,
                    MIN_WARDROBE_PHOTOS
                  )} of ${MIN_WARDROBE_PHOTOS} added)`
                : "(optional)"}
            </label>
            <ImageUploader
              key={activeTab}
              images={activeSideData.photos}
              onChange={(imgs) =>
                updateActiveSide((curr) => ({
                  ...withWardrobePhotoEvents(
                    curr,
                    reconcileWardrobePhotoEvents(curr.photos, curr.photoEvents, imgs),
                  ),
                  photos: imgs,
                }))
              }
              maxImages={12}
              columns={2}
              uploadCategory={activeTab === "bride" ? "bride_outfit" : "groom_outfit"}
              buttonLabel="Add outfit photos or references"
              highlightPhotoValue={
                !focusTarget?.side || focusTarget.side === activeTab
                  ? focusTarget?.photoValue
                  : undefined
              }
              highlightNonce={focusTarget?.nonce}
            />
            {activeSideData.photos.length > 0 && (
              <div className="space-y-2 pt-2">
                <p className="text-xs text-[#6B655D]">
                  Optionally label each reference by event. Unlabelled photos stay in this wardrobe group.
                </p>
                <datalist id={`q13-wardrobe-events-${activeTab}`}>
                  {["Mehendi", "Wedding", "Cocktail", "Sangeet", "Haldi", "Reception"].map((event) => (
                    <option key={event} value={event} />
                  ))}
                </datalist>
                {activeSideData.photos.map((photo, index) => (
                  <div key={`${photo}_${index}`} className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <span className="text-xs text-[#6B655D] sm:w-28 shrink-0">Photo {index + 1}</span>
                    <input
                      type="text"
                      list={`q13-wardrobe-events-${activeTab}`}
                      value={activeSideData.photoEvents?.[index] || ""}
                      onChange={(event) => {
                        const photoEvents = getWardrobePhotoEvents(activeSideData);
                        photoEvents[index] = event.target.value;
                        updateActiveSide((curr) => withWardrobePhotoEvents(curr, photoEvents));
                      }}
                      maxLength={80}
                      placeholder="Event name, e.g. Mehendi"
                      aria-label={`Event label for outfit photo ${index + 1}`}
                      className="w-full px-3 py-2 text-sm bg-white border border-[#E8E8E8] rounded-lg focus:outline-hidden focus:border-[#1A1A1A] min-h-[42px]"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Gentle non-blocking hint when one side still has no entries */}
      {nonBlockingEmptyHint && (
        <p className="text-xs sm:text-sm text-[#8C7043] px-1 pt-1">
          {nonBlockingEmptyHint}
        </p>
      )}
    </div>
  );
};

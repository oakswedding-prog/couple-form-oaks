/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from "react";
import { Plus } from "lucide-react";
import type {
  PartnerSlot,
  QuestionnaireAnswers,
  WardrobeEventDetails,
  WardrobeSideData,
} from "../types/questionnaire.ts";
import { MAX_DECOR_EVENTS, normalizeEventName } from "../utils/decorEvents.ts";
import {
  createEmptyWardrobeSide,
  getWardrobePhotoEvents,
  sanitizeWardrobeSide,
  withWardrobePhotoEvents,
} from "../utils/wardrobe.ts";
import { ImageUploader } from "./ImageUploader.tsx";
import { MIN_WARDROBE_PHOTOS } from "../config/questionnaireRequirements.ts";
import { countRequirementPhotos } from "../utils/requirements.ts";

interface WardrobeEventQuestionProps {
  events?: WardrobeEventDetails[];
  wardrobe?: QuestionnaireAnswers["wardrobe"];
  partner1: string;
  partner2: string;
  splitModeEnabled: boolean;
  fillMode: "together" | "separate";
  activePartner: PartnerSlot;
  requireMinimums?: boolean;
  focusTarget?: { side?: "bride" | "groom"; photoValue?: string; nonce: number } | null;
  onEventsChange: (events: WardrobeEventDetails[]) => void;
  onWardrobeChange: (wardrobe: {
    bride: WardrobeSideData;
    groom: WardrobeSideData;
  }) => void;
}

const SUGGESTED_EVENTS = ["Haldi", "Sangeet", "Wedding", "Reception"];

function getEventPhotos(side: WardrobeSideData, eventName: string): string[] {
  const normalized = eventName.trim().toLocaleLowerCase();
  const eventLabels = getWardrobePhotoEvents(side);
  return side.photos.filter(
    (_, index) => eventLabels[index].trim().toLocaleLowerCase() === normalized
  );
}

function replaceEventPhotos(
  side: WardrobeSideData,
  eventName: string,
  nextEventPhotos: string[]
): WardrobeSideData {
  const labels = getWardrobePhotoEvents(side);
  const normalized = eventName.trim().toLocaleLowerCase();
  const nextPhotos: string[] = [];
  const nextLabels: string[] = [];
  let inserted = false;

  side.photos.forEach((photo, index) => {
    if (labels[index].trim().toLocaleLowerCase() === normalized) {
      if (!inserted) {
        nextEventPhotos.forEach((eventPhoto) => {
          nextPhotos.push(eventPhoto);
          nextLabels.push(eventName);
        });
        inserted = true;
      }
      return;
    }
    nextPhotos.push(photo);
    nextLabels.push(labels[index]);
  });

  if (!inserted) {
    nextEventPhotos.forEach((eventPhoto) => {
      nextPhotos.push(eventPhoto);
      nextLabels.push(eventName);
    });
  }

  return withWardrobePhotoEvents(
    { ...side, photos: nextPhotos },
    nextLabels
  );
}

export const WardrobeEventQuestion: React.FC<WardrobeEventQuestionProps> = ({
  events = [],
  wardrobe,
  partner1,
  partner2,
  splitModeEnabled,
  fillMode,
  activePartner,
  requireMinimums = false,
  focusTarget = null,
  onEventsChange,
  onWardrobeChange,
}) => {
  const [eventNameDraft, setEventNameDraft] = useState("");
  const [eventError, setEventError] = useState("");
  const [activeEventId, setActiveEventId] = useState(events[0]?.id || "");
  const [sideTab, setSideTab] = useState<"bride" | "groom">(
    activePartner === "partnerB" ? "groom" : "bride"
  );

  const bride = sanitizeWardrobeSide(wardrobe?.bride || createEmptyWardrobeSide());
  const groom = sanitizeWardrobeSide(wardrobe?.groom || createEmptyWardrobeSide());
  const currentEvent = events.find((event) => event.id === activeEventId) || events[0];
  const separate = splitModeEnabled && fillMode === "separate";
  const lockedSide = separate
    ? activePartner === "partnerA" ? "groom" : "bride"
    : null;
  const selectedSide = separate ? (activePartner === "partnerA" ? "bride" : "groom") : sideTab;
  const currentSide = selectedSide === "bride" ? bride : groom;
  const sideDetailsKey = selectedSide === "bride" ? "partnerA" : "partnerB";
  const currentDetails = currentEvent?.[sideDetailsKey] || {};
  const sideName = selectedSide === "bride"
    ? partner1.trim() || "Partner 1"
    : partner2.trim() || "Partner 2";

  const updateSide = (nextSide: WardrobeSideData) => {
    onWardrobeChange({
      bride: selectedSide === "bride" ? nextSide : bride,
      groom: selectedSide === "groom" ? nextSide : groom,
    });
  };

  const addEvent = (rawName = eventNameDraft) => {
    const name = normalizeEventName(rawName);
    if (!name) {
      setEventError("Enter an event name.");
      return;
    }
    if (events.length >= MAX_DECOR_EVENTS) {
      setEventError(`You can add up to ${MAX_DECOR_EVENTS} events.`);
      return;
    }
    if (events.some((event) => event.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())) {
      setEventError("That event is already listed.");
      return;
    }
    const idBase = `wardrobe_${name.toLocaleLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "event"}`;
    const existingIds = new Set(events.map((event) => event.id));
    let id = idBase;
    let suffix = 2;
    while (existingIds.has(id)) id = `${idBase}_${suffix++}`;
    const next = [...events, { id, name }];
    onEventsChange(next);
    setActiveEventId(id);
    setEventNameDraft("");
    setEventError("");
  };

  const updateDetails = (field: string, value: string) => {
    if (!currentEvent) return;
    const next = events.map((event) =>
      event.id === currentEvent.id
        ? {
            ...event,
            [sideDetailsKey]: {
              ...event[sideDetailsKey],
              [field]: value,
            },
          }
        : event
    );
    onEventsChange(next);
  };

  return (
    <section className="space-y-4">
      <div>
        <h3 className="text-base font-semibold text-[#1A1A1A]">Wedding wardrobe by event</h3>
        <p className="mt-1 text-sm text-[#6B655D]">
          Add events, then attach each partner&apos;s outfit photos and designer or store details.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {events.map((event) => (
          <button
            key={event.id}
            type="button"
            onClick={() => setActiveEventId(event.id)}
            aria-pressed={currentEvent?.id === event.id}
            className={`min-h-[42px] px-4 py-2 rounded-xl border text-sm font-medium ${
              currentEvent?.id === event.id
                ? "bg-[#1A1A1A] text-white border-[#1A1A1A]"
                : "bg-white text-[#5F5F5F] border-[#E8E8E8]"
            }`}
          >
            {event.name}
          </button>
        ))}
      </div>

      {events.length < MAX_DECOR_EVENTS && (
        <div className="p-4 bg-[#FAFAFA] border border-[#E8E8E8] rounded-2xl space-y-3">
          <div className="flex flex-wrap gap-2">
            {SUGGESTED_EVENTS.filter((name) =>
              !events.some((event) => event.name.toLocaleLowerCase() === name.toLocaleLowerCase())
            ).map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => addEvent(name)}
                className="min-h-[38px] px-3 py-2 rounded-lg border border-[#E8E8E8] bg-white text-sm text-[#4A453E]"
              >
                + {name}
              </button>
            ))}
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              value={eventNameDraft}
              onChange={(event) => {
                setEventNameDraft(event.target.value);
                setEventError("");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addEvent();
                }
              }}
              maxLength={40}
              aria-label="Add another wardrobe event"
              placeholder="Another event name"
              className="flex-1 px-4 py-3 text-base bg-white border border-[#E8E8E8] rounded-xl"
            />
            <button
              type="button"
              onClick={() => addEvent()}
              className="min-h-[48px] px-5 py-3 bg-[#1A1A1A] text-white rounded-xl text-sm font-medium flex items-center justify-center gap-2"
            >
              <Plus className="w-4 h-4" /> Add event
            </button>
          </div>
          {eventError && <p className="text-xs text-red-700" role="alert">{eventError}</p>}
        </div>
      )}

      {!currentEvent ? (
        <p className="p-4 rounded-xl bg-[#FAF8F5] text-sm text-[#6B655D]">
          Add an event to enter outfit details and photos.
        </p>
      ) : (
        <div className="space-y-4 p-4 sm:p-5 bg-[#FAFAFA] border border-[#E8E8E8] rounded-2xl">
          {!separate && (
            <div className="grid grid-cols-2 gap-1 p-1 bg-[#F2EFE9] border border-[#E8E8E8] rounded-2xl">
              {([
                ["bride", partner1.trim() || "Partner 1"],
                ["groom", partner2.trim() || "Partner 2"],
              ] as const).map(([side, name]) => (
                <button
                  key={side}
                  type="button"
                  onClick={() => setSideTab(side)}
                  aria-pressed={selectedSide === side}
                  className={`min-h-[42px] px-3 py-2 rounded-xl text-sm font-medium ${
                    selectedSide === side ? "bg-white text-[#1A1A1A] shadow-2xs" : "text-[#5F5F5F]"
                  }`}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
          {lockedSide === selectedSide ? (
            <p className="text-sm text-[#6B655D]">{sideName} will add their outfit details.</p>
          ) : (
            <>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm font-semibold text-[#1A1A1A]">
                  {sideName}&apos;s {currentEvent.name} outfit
                </p>
                {requireMinimums && (
                  <p className="text-xs text-[#6B655D]">
                    At least {MIN_WARDROBE_PHOTOS} photos across events ·{" "}
                    {Math.min(
                      countRequirementPhotos(currentSide.photos),
                      MIN_WARDROBE_PHOTOS
                    )}{" "}
                    of {MIN_WARDROBE_PHOTOS} added
                  </p>
                )}
              </div>
              <ImageUploader
                images={getEventPhotos(currentSide, currentEvent.name)}
                onChange={(photos) =>
                  updateSide(replaceEventPhotos(currentSide, currentEvent.name, photos))
                }
                maxImages={12}
                columns={2}
                uploadCategory={selectedSide === "bride" ? "bride_outfit" : "groom_outfit"}
                buttonLabel={`Add ${currentEvent.name} outfit photos`}
                highlightPhotoValue={
                  !focusTarget?.side || focusTarget.side === selectedSide
                    ? focusTarget?.photoValue
                    : undefined
                }
                highlightNonce={focusTarget?.nonce}
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="block text-xs font-medium text-[#5F5F5F]">Designer name</span>
                  <input
                    value={currentDetails.designerName || ""}
                    onChange={(event) => updateDetails("designerName", event.target.value)}
                    className="w-full px-3 py-2.5 text-base bg-white border border-[#E8E8E8] rounded-xl"
                  />
                </label>
                <label className="space-y-1">
                  <span className="block text-xs font-medium text-[#5F5F5F]">Designer Instagram link</span>
                  <input
                    type="url"
                    value={currentDetails.designerInstagramUrl || ""}
                    onChange={(event) => updateDetails("designerInstagramUrl", event.target.value)}
                    placeholder="https://instagram.com/..."
                    className="w-full px-3 py-2.5 text-base bg-white border border-[#E8E8E8] rounded-xl"
                  />
                </label>
                <label className="space-y-1">
                  <span className="block text-xs font-medium text-[#5F5F5F]">Store name</span>
                  <input
                    value={currentDetails.storeName || ""}
                    onChange={(event) => updateDetails("storeName", event.target.value)}
                    className="w-full px-3 py-2.5 text-base bg-white border border-[#E8E8E8] rounded-xl"
                  />
                </label>
                <label className="space-y-1">
                  <span className="block text-xs font-medium text-[#5F5F5F]">Store Instagram link</span>
                  <input
                    type="url"
                    value={currentDetails.storeInstagramUrl || ""}
                    onChange={(event) => updateDetails("storeInstagramUrl", event.target.value)}
                    placeholder="https://instagram.com/..."
                    className="w-full px-3 py-2.5 text-base bg-white border border-[#E8E8E8] rounded-xl"
                  />
                </label>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
};

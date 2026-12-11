import React, { useEffect, useMemo, useState } from "react";
import { ImageOff, LoaderCircle, X } from "lucide-react";
import type { DraftRecord } from "../types/questionnaire.ts";
import { resolveMediaUrl } from "../lib/submissions.ts";
import { isLegacyQuestionnaire } from "../config/questionnaireContent.ts";

interface DraftAnswersDialogProps {
  draft: DraftRecord | null;
  onClose: () => void;
}

interface AnswerRow {
  label: string;
  value: string;
}

interface DraftPhoto {
  source: string;
  label: string;
}

const TOP_LEVEL_LABELS: Record<string, string> = {
  partner1: "Partner 1",
  partner2: "Partner 2",
  weddingDate: "Wedding date",
  phone: "Phone",
  email: "Email",
  q1_calls: "Q1 · Names and nicknames",
  q2_workPassion: "Q2 · Work and passions",
  q3_firstMeet: "Q3 · How you first met",
  q4_firstImpression: "Q4 · First impressions",
  q5_threeWords: "Q5 · Three words",
  q6_activities: "Q6 · Shared activities",
  q7_loveMost: "Q7 · What you love most",
  q8_funnyStory: "Q8 · Funny stories",
  q9_proposal: "Q9 · Proposal",
  q10_people: "Q10 · Important people",
  q11_filmFeel: "Q11 · Film style",
  q12_references: "Q12 · Visual references",
  wardrobe: "Wardrobe",
  weddingOutfits: "Wedding outfits",
  decorEvents: "Decor and events",
  decorMoodBoard: "Decor moodboard",
  q13_tone: "Q13 · Tone",
  q14_moments: "Q14 · Must-capture moments",
  q15_captureAvoid: "Q15 · Please avoid",
  q16_nonNegotiables: "Q16 · Non-negotiables",
  q17_emotional: "Q17 · Emotional priorities",
  q18_cameraVersatility: "Q18 · Camera comfort",
  choosingOaks: "Why you chose OAKS",
  q20_guidanceComfort: "Q20 · Direction and guidance",
  q21_comfortTips: "Q21 · Comfort tips",
  q22_futureFeeling: "Q22 · How you want to feel",
  primaryContact: "Primary contact",
  loveStoryNarrative: "Your story",
  q23_oneLastThing: "Q23 · One last thing",
  partnerAnswers: "Partner-specific answers",
};

const MEDIA_KEY = /(?:image|photo|picture|thumbnail|avatar)/i;
const HIDDEN_MEDIA_KEY = /^(?:url|photoUrl|imageUrl|storagePath|image|images|photos)$/i;
const INTERNAL_KEY = /^(?:id|status|updatedAt|createdAt|errorCode|ownerUid|participantUids|questionnaireVersion)$/i;

function labelForKey(key: string): string {
  return (
    TOP_LEVEL_LABELS[key] ||
    key
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ")
      .replace(/\b\w/g, (letter) => letter.toUpperCase())
  );
}

function isLikelyMedia(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("gs://") ||
    trimmed.startsWith("submissions/") ||
    trimmed.startsWith("data:image/") ||
    /\.(?:jpe?g|png|webp|gif|heic)(?:[?#].*)?$/i.test(trimmed)
  );
}

function collectPhotos(
  value: unknown,
  key = "",
  path: string[] = [],
  insideMediaCollection = false
): DraftPhoto[] {
  if (typeof value === "string") {
    const isMedia = insideMediaCollection || MEDIA_KEY.test(key);
    return isMedia && isLikelyMedia(value)
      ? [{ source: value, label: path.filter(Boolean).map(labelForKey).join(" · ") || "Uploaded photo" }]
      : [];
  }
  if (Array.isArray(value)) {
    const isMediaCollection = insideMediaCollection || /^(?:images|photos|references)$/i.test(key);
    return value.flatMap((item, index) =>
      collectPhotos(item, key, [...path, String(index + 1)], isMediaCollection)
    );
  }
  if (!value || typeof value !== "object") return [];

  return Object.entries(value as Record<string, unknown>).flatMap(([childKey, childValue]) =>
    collectPhotos(
      childValue,
      childKey,
      [...path, childKey],
      insideMediaCollection || /^(?:images|photos|references)$/i.test(childKey)
    )
  );
}

function collectAnswerRows(
  value: unknown,
  path: string[] = [],
  rows: AnswerRow[] = [],
  insideMediaCollection = false
): AnswerRow[] {
  if (value === null || value === undefined) return rows;

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (
      !trimmed ||
      insideMediaCollection ||
      (path.length > 0 && (HIDDEN_MEDIA_KEY.test(path[path.length - 1]) || MEDIA_KEY.test(path[path.length - 1]) && isLikelyMedia(trimmed)))
    ) {
      return rows;
    }
    rows.push({ label: path.map(labelForKey).join(" · "), value: trimmed });
    return rows;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    rows.push({ label: path.map(labelForKey).join(" · "), value: String(value) });
    return rows;
  }

  if (Array.isArray(value)) {
    const mediaCollection =
      insideMediaCollection ||
      (path.length > 0 && /^(?:images|photos|references)$/i.test(path[path.length - 1]));
    value.forEach((item, index) => {
      collectAnswerRows(item, [...path, `Item ${index + 1}`], rows, mediaCollection);
    });
    return rows;
  }

  for (const [key, childValue] of Object.entries(value as Record<string, unknown>)) {
    if (INTERNAL_KEY.test(key) || HIDDEN_MEDIA_KEY.test(key)) continue;
    const nextPath = [...path, key];
    collectAnswerRows(
      childValue,
      nextPath,
      rows,
      insideMediaCollection || /^(?:images|photos|references)$/i.test(key)
    );
  }
  return rows;
}

export const DraftAnswersDialog: React.FC<DraftAnswersDialogProps> = ({
  draft,
  onClose,
}) => {
  const [resolvedPhotos, setResolvedPhotos] = useState<Record<string, string>>({});
  const [loadingPhotos, setLoadingPhotos] = useState(false);

  const photos = useMemo(() => {
    if (!draft) return [];
    const answerPhotos = collectPhotos(draft.answers);
    const uploadedStatusPhotos = Object.values(draft.photoStatuses || {})
      .filter((entry) => entry.status === "uploaded" && entry.storagePath)
      .map((entry) => ({
        source: entry.storagePath!,
        label: entry.label || entry.category || "Uploaded photo",
      }));
    const unique = new Map<string, DraftPhoto>();
    [...answerPhotos, ...uploadedStatusPhotos].forEach((photo) => {
      unique.set(photo.source, photo);
    });
    return Array.from(unique.values());
  }, [draft]);

  const answersForDisplay = useMemo(() => {
    if (
      !draft ||
      (draft.status === "submitted" && isLegacyQuestionnaire(draft.answers))
    ) {
      return draft?.answers;
    }
    const {
      q1_calls: _q1Calls,
      q3_firstMeet: _firstMeet,
      q4_firstImpression: _firstImpression,
      q6_activities: _activities,
      q7_loveMost: _loveMost,
      q8_funnyStory: _funnyStory,
      ...currentAnswers
    } = draft.answers;
    return {
      ...currentAnswers,
      q12_references: {
        ...currentAnswers.q12_references,
        notes: "",
      },
    };
  }, [draft]);

  const answerRows = useMemo(
    () => (answersForDisplay ? collectAnswerRows(answersForDisplay) : []),
    [answersForDisplay]
  );

  useEffect(() => {
    if (!draft || photos.length === 0) {
      setResolvedPhotos({});
      return;
    }
    let cancelled = false;
    setLoadingPhotos(true);
    void Promise.all(
      photos.map(async (photo) => [
        photo.source,
        (await resolveMediaUrl(photo.source)) || "",
      ] as const)
    ).then((entries) => {
      if (!cancelled) setResolvedPhotos(Object.fromEntries(entries));
    }).finally(() => {
      if (!cancelled) setLoadingPhotos(false);
    });
    return () => {
      cancelled = true;
    };
  }, [draft?.id, photos]);

  useEffect(() => {
    if (!draft) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [draft, onClose]);

  if (!draft) return null;

  const title =
    draft.partner1 || draft.partner2
      ? `${draft.partner1 || "Partner 1"} & ${draft.partner2 || "Partner 2"}`
      : "Unnamed couple";

  return (
    <div
      className="fixed inset-0 z-[100] bg-black/45 p-3 sm:p-6 flex items-center justify-center"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="draft-answers-title"
        className="w-full max-w-5xl max-h-[92dvh] overflow-hidden rounded-2xl bg-[#FAF8F5] border border-[#E5DDD2] shadow-2xl flex flex-col"
      >
        <header className="flex items-start justify-between gap-4 p-5 sm:p-6 border-b border-[#E5DDD2] bg-white">
          <div>
            <p className="text-[10px] uppercase tracking-[0.2em] font-semibold text-[#9A7B4F]">
              Read-only draft
            </p>
            <h2
              id="draft-answers-title"
              className="font-cormorant text-3xl text-[#1A1A1A]"
            >
              {title}
            </h2>
            <p className="text-xs text-[#7A756D] mt-1">
              Saved answers and uploaded photos. Viewing does not edit or submit this draft.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close draft answers"
            className="p-2 rounded-lg text-[#6A655D] hover:bg-[#F2ECE1]"
          >
            <X className="w-5 h-5" />
          </button>
        </header>

        <div className="overflow-y-auto p-4 sm:p-6 space-y-5">
          <section className="rounded-xl bg-white border border-[#E5DDD2] p-4">
            <h3 className="font-semibold text-sm text-[#1A1A1A] mb-3">Uploaded photos</h3>
            {photos.length === 0 ? (
              <p className="text-sm text-[#7A756D]">No uploaded photos were saved with this draft.</p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                {photos.map((photo) => {
                  const src = resolvedPhotos[photo.source];
                  return (
                    <figure
                      key={photo.source}
                      className="min-w-0 overflow-hidden rounded-lg border border-[#E5DDD2] bg-[#FAF8F5]"
                    >
                      {src ? (
                        <img
                          src={src}
                          alt={photo.label}
                          className="w-full h-36 object-cover"
                          loading="lazy"
                        />
                      ) : (
                        <div className="h-36 flex flex-col items-center justify-center gap-2 text-[#8A857D]">
                          {loadingPhotos ? (
                            <LoaderCircle className="w-5 h-5 animate-spin" />
                          ) : (
                            <ImageOff className="w-5 h-5" />
                          )}
                          <span className="text-[11px]">
                            {loadingPhotos ? "Loading photo…" : "Photo unavailable"}
                          </span>
                        </div>
                      )}
                      <figcaption className="px-2.5 py-2 text-xs text-[#4A453E] truncate">
                        {photo.label}
                      </figcaption>
                    </figure>
                  );
                })}
              </div>
            )}
          </section>

          <section className="rounded-xl bg-white border border-[#E5DDD2] p-4">
            <h3 className="font-semibold text-sm text-[#1A1A1A] mb-3">Saved answers</h3>
            {answerRows.length === 0 ? (
              <p className="text-sm text-[#7A756D]">No written answers have been saved yet.</p>
            ) : (
              <dl className="space-y-3">
                {answerRows.map((row, index) => (
                  <div
                    key={`${row.label}-${index}`}
                    className="grid sm:grid-cols-[220px_minmax(0,1fr)] gap-1 sm:gap-4 border-b border-[#F0ECE6] pb-3 last:border-0 last:pb-0"
                  >
                    <dt className="text-xs font-semibold text-[#8C7043]">{row.label}</dt>
                    <dd className="text-sm text-[#2E2A25] whitespace-pre-wrap break-words">
                      {row.value}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
        </div>
      </section>
    </div>
  );
};

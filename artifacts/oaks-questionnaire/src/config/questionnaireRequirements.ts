/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Single place for every "minimum" the questionnaire enforces on NEW drafts.
 * Change a number here and the validation, counters and messages follow.
 */
export const MIN_VIP_PER_SIDE = 5;
export const MIN_REFERENCE_PHOTOS = 3;
export const MIN_REFERENCE_LINKS = 1;
export const MIN_WARDROBE_PHOTOS = 3;
export const MIN_WARDROBE_LINKS = 1;
export const MIN_DECOR_PHOTOS_PER_EVENT = 3;
export const MIN_DECOR_LINKS_PER_EVENT = 1;
export const REQUIRE_COUPLE_PHOTO = true;

/** Version 2 introduced the existing couple/reference/wardrobe/event minimums. */
export const MINIMUM_REQUIREMENTS_VERSION = 2;

/**
 * Stamped on every NEW draft (`answers.requirementsVersion`). Version 3 adds
 * strict link/photo handling and per-event decor minimums.
 */
export const CURRENT_REQUIREMENTS_VERSION = 3;

/**
 * Set to `true` to also apply the new minimums to drafts/submissions that already exist
 * (for example a couple reopening an already-sent submission through a resume link).
 */
export const APPLY_NEW_REQUIREMENTS_TO_EXISTING = false;

/**
 * When `false` (default), new drafts cannot be sent while any photo has failed,
 * been lost, is still uploading, or a required photo minimum is missing.
 * If set to `true`, couples can confirm and send anyway, recording missing photos as before.
 */
export const ALLOW_SEND_WITH_MISSING_PHOTOS = false;

export function usesNewRequirements(
  answers: { requirementsVersion?: number } | null | undefined
): boolean {
  if (APPLY_NEW_REQUIREMENTS_TO_EXISTING) return true;
  return (answers?.requirementsVersion ?? 0) >= MINIMUM_REQUIREMENTS_VERSION;
}

export function usesLatestRequirements(
  answers: { requirementsVersion?: number } | null | undefined
): boolean {
  if (APPLY_NEW_REQUIREMENTS_TO_EXISTING) return true;
  return (answers?.requirementsVersion ?? 0) >= CURRENT_REQUIREMENTS_VERSION;
}

export function usesPhotoSendGate(
  answers: { photoSendGate?: boolean } | null | undefined
): boolean {
  if (APPLY_NEW_REQUIREMENTS_TO_EXISTING) return true;
  return answers?.photoSendGate === true;
}

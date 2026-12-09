/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const INVALID_WEB_LINK_MESSAGE =
  "That doesn't look like a link. Please paste the full address.";

/**
 * Accepts a web address with or without a scheme and returns a normalized URL.
 * Scheme-less addresses are treated as HTTPS. Other protocols and plain text
 * are rejected so only usable web links count toward questionnaire minimums.
 */
export function normalizeWebUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  try {
    const parsed = new URL(candidate);
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      !parsed.hostname.includes(".")
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function isValidWebUrl(value: string): boolean {
  return normalizeWebUrl(value) !== null;
}

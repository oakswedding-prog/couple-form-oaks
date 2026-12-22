import { createHash, randomUUID } from "node:crypto";
import type { JWTPayload } from "jose";
import { isStudioAdmin, verifyFirebaseToken } from "./firebase-auth-verify.js";
import { getEmailAdminFirestore } from "./email-admin-firestore.js";

export type EmailKind = "studio" | "couple";
export type EmailDeliveryStatus = "sent" | "delivered" | "bounced" | "failed" | "skipped";

export interface EmailDeliveryResult {
  kind: EmailKind;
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

export interface EmailAttemptGroup {
  sent: boolean;
  skipped?: boolean;
  recipients: EmailDeliveryResult[];
}

export interface NotifyResponseBody {
  success: boolean;
  notified: boolean;
  coupleReceiptSent: boolean;
  resultSaved?: boolean;
  resultSaveWarning?: string;
  studio: EmailAttemptGroup;
  couple: EmailAttemptGroup;
  results: EmailDeliveryResult[];
  errors: string[];
}

interface SubmissionForEmail {
  id?: string;
  ownerUid?: string;
  participantUids?: unknown;
  displayId?: string;
  partner1?: string;
  partner2?: string;
  weddingDate?: string;
  phone?: string;
  email?: string;
  submittedAt?: string;
  recoveredFromDraft?: boolean;
  recoveryCompletenessNote?: string;
  answers?: Record<string, unknown>;
  fillMode?: string;
  submittedIncompletePartner?: string | null;
  partnerProgress?: Record<string, { done?: boolean; doneAt?: string }>;
}

interface SendOptions {
  runId: string;
  submissionId: string;
  record: SubmissionForEmail;
  requestHost?: string;
  sendOnly?: EmailKind;
  onlyRecipient?: string;
  testOnly?: boolean;
}

interface HandlerDependencies {
  verifyToken?: (token: string) => Promise<JWTPayload>;
  authorizeAdmin?: (identity: JWTPayload, token: string) => Promise<boolean>;
  loadSubmission?: (submissionId: string) => Promise<SubmissionForEmail | null>;
  persistResults?: (
    submissionId: string,
    results: EmailDeliveryResult[],
    activePartner?: string,
  ) => Promise<void>;
  logResultSaveFailure?: (
    submissionId: string,
    message: string,
  ) => Promise<void>;
  send?: (options: SendOptions) => Promise<NotifyResponseBody>;
}

const DEFAULT_FROM_EMAIL = "OAKS Wedding <hello@mail.oakswedding.com>";
const DEFAULT_REPLY_TO_EMAIL = "mywedding@oakswedding.com";
const DEFAULT_STUDIO_EMAIL = "mywedding@oakswedding.com";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RETRY_DELAYS_MS = [500, 1500];
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

function trimText(value: unknown, maxLength = 1000): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeEmail(value: unknown): string {
  return trimText(value, 320).toLowerCase();
}

function isValidEmail(value: unknown): value is string {
  return typeof value === "string" && value.length <= 320 && EMAIL_PATTERN.test(value);
}

function uniqueEmails(values: unknown[]): string[] {
  const result = new Map<string, string>();
  for (const value of values) {
    const trimmed = trimText(value, 320);
    if (!trimmed) continue;
    const key = normalizeEmail(trimmed);
    if (!result.has(key)) result.set(key, trimmed);
  }
  return Array.from(result.values());
}

function stableRecipientKey(recipient: string): string {
  return createHash("sha256").update(normalizeEmail(recipient)).digest("hex").slice(0, 20);
}

function safeRunId(value: unknown): string {
  const candidate = trimText(value, 120).replace(/[^A-Za-z0-9_-]/g, "_");
  return candidate || randomUUID();
}

function getStudioRecipientEntries(): Array<{ recipient: string; invalid: boolean }> {
  const configured = (process.env.NOTIFY_EMAILS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const recipients = uniqueEmails([DEFAULT_STUDIO_EMAIL, ...configured]);
  const allTokens = [DEFAULT_STUDIO_EMAIL, ...configured];
  const invalidConfigured = allTokens
    .filter((recipient) => !isValidEmail(recipient))
    .map((recipient) => ({ recipient, invalid: true }));
  const validRecipients = recipients.map((recipient) => ({ recipient, invalid: false }));
  return [...validRecipients, ...invalidConfigured];
}

function getCoupleRecipients(record: SubmissionForEmail): string[] {
  const answers = record.answers || {};
  const partnerEmails = answers.partnerEmails;
  const partnerEmailValues =
    partnerEmails && typeof partnerEmails === "object"
      ? Object.values(partnerEmails as Record<string, unknown>)
      : [];
  return uniqueEmails([record.email, answers.email, ...partnerEmailValues]);
}

function getSeparatePartnerNote(record: SubmissionForEmail): string {
  if (record.fillMode !== "separate") return "";
  const part = trimText(record.submittedIncompletePartner, 160);
  if (part) return `A partner submitted early; still waiting for ${part}.`;
  const progress = record.partnerProgress || {};
  const completed = Object.entries(progress)
    .filter(([, value]) => value?.done)
    .map(([slot]) => slot === "partnerA" ? record.partner1 || "Partner 1" : record.partner2 || "Partner 2");
  return completed.length > 0
    ? `Completed part: ${completed.join(" and ")}.`
    : "This questionnaire was filled separately.";
}

function createBaseMessage(record: SubmissionForEmail, requestHost?: string) {
  const partner1 = trimText(record.partner1, 160) || "Partner 1";
  const partner2 = trimText(record.partner2, 160) || "Partner 2";
  const displayId = trimText(record.displayId, 80) || trimText(record.id, 160) || "Unnumbered";
  const weddingDate = trimText(record.weddingDate, 120) || "Not provided";
  const phone = trimText(record.phone, 160) || "Not provided";
  const email = trimText(record.email, 320) || "Not provided";
  const submittedAt = trimText(record.submittedAt, 80) || new Date().toISOString();
  const answers = record.answers || {};
  const couplePhotoCount = 0;
  const separateNote = getSeparatePartnerNote(record);
  const dashboardUrl = requestHost ? `https://${requestHost}/admin` : "https://oakswedding.com/admin";
  const detailsHtml = `
    <p><strong>Wedding Date:</strong> ${escapeHtml(weddingDate)}</p>
    <p><strong>Phone:</strong> ${escapeHtml(phone)}</p>
    <p><strong>Email:</strong> ${escapeHtml(email)}</p>
    <p><strong>Submitted At:</strong> ${escapeHtml(submittedAt)}</p>
    ${separateNote ? `<p><strong>Separate-fill status:</strong> ${escapeHtml(separateNote)}</p>` : ""}
  `;
  const detailsText = [
    `Wedding Date: ${weddingDate}`,
    `Phone: ${phone}`,
    `Email: ${email}`,
    `Submitted At: ${submittedAt}`,
    ...(separateNote ? [`Separate-fill status: ${separateNote}`] : []),
  ].join("\n");
  return {
    partner1,
    partner2,
    displayId,
    weddingDate,
    phone,
    email,
    submittedAt,
    answers,
    couplePhotoCount,
    separateNote,
    dashboardUrl,
    detailsHtml,
    detailsText,
  };
}

function temporaryStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

async function sendOneEmail(
  kind: EmailKind,
  recipient: string,
  options: SendOptions,
  message: { subject: string; html: string; text: string },
): Promise<EmailDeliveryResult> {
  const at = () => new Date().toISOString();
  const initial: EmailDeliveryResult = {
    kind,
    recipient,
    status: "failed",
    attemptedAt: at(),
    attempts: 0,
    runId: options.runId,
  };
  if (!isValidEmail(recipient)) {
    return {
      ...initial,
      status: "skipped",
      error: `${kind === "studio" ? "Studio alert" : "Couple receipt"}: invalid email address.`,
    };
  }

  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return {
      ...initial,
      error: "RESEND_API_KEY is not configured on the server.",
      httpStatus: 500,
    };
  }

  const from = process.env.RESEND_FROM_EMAIL?.trim() || DEFAULT_FROM_EMAIL;
  const replyTo = process.env.RESEND_REPLY_TO?.trim() || DEFAULT_REPLY_TO_EMAIL;
  const key = `oaks/${kind}/${options.runId}/${stableRecipientKey(recipient)}`;
  const tags = [
    { name: "submission_id", value: options.submissionId.slice(0, 256) },
    { name: "email_kind", value: kind },
    { name: "notification_run_id", value: options.runId.slice(0, 256) },
  ];

  let lastError = "Unknown Resend error.";
  let lastStatus = 502;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    initial.attempts = attempt;
    initial.attemptedAt = at();
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify({
          from,
          to: [recipient],
          reply_to: replyTo,
          subject: message.subject,
          html: message.html,
          text: message.text,
          tags,
        }),
        signal: AbortSignal.timeout(12_000),
      });
      lastStatus = response.status;
      const responseText = await response.text();
      let responseBody: { id?: unknown; message?: unknown; name?: unknown } = {};
      try {
        responseBody = responseText ? JSON.parse(responseText) : {};
      } catch {
        responseBody = {};
      }
      if (response.ok && typeof responseBody.id === "string") {
        return {
          ...initial,
          status: "sent",
          httpStatus: response.status,
          messageId: responseBody.id,
        };
      }
      lastError =
        trimText(responseBody.message, 500) ||
        trimText(responseBody.name, 200) ||
        trimText(responseText, 500) ||
        `Resend returned HTTP ${response.status}.`;
      if (!temporaryStatus(response.status) || attempt === MAX_ATTEMPTS) break;
    } catch (error) {
      lastStatus = 502;
      lastError =
        error instanceof Error
          ? trimText(error.message, 500)
          : "Network error calling Resend.";
      if (attempt === MAX_ATTEMPTS) break;
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt - 1]));
  }

  return {
    ...initial,
    status: "failed",
    httpStatus: lastStatus,
    error: `Resend error ${lastStatus}: ${lastError}`,
  };
}

export async function sendOaksEmails(options: SendOptions): Promise<NotifyResponseBody> {
  const base = createBaseMessage(options.record, options.requestHost);
  const allStudioRecipients = getStudioRecipientEntries();
  const allCoupleRecipients = options.testOnly
    ? [options.onlyRecipient || ""]
    : getCoupleRecipients(options.record);
  const selectedRecipients =
    options.onlyRecipient && options.sendOnly
      ? (options.sendOnly === "studio" ? allStudioRecipients : allCoupleRecipients)
          .filter((entry) => normalizeEmail(typeof entry === "string" ? entry : entry.recipient) === normalizeEmail(options.onlyRecipient))
      : null;
  const targetIsAllowed =
    !options.onlyRecipient ||
    !options.sendOnly ||
    (options.sendOnly === "studio"
      ? allStudioRecipients.some((entry) => normalizeEmail(entry.recipient) === normalizeEmail(options.onlyRecipient))
      : allCoupleRecipients.some((entry) => normalizeEmail(entry) === normalizeEmail(options.onlyRecipient)));
  const studioRecipients = selectedRecipients && options.sendOnly === "studio"
    ? selectedRecipients as Array<{ recipient: string; invalid: boolean }>
    : allStudioRecipients;
  const coupleRecipients = selectedRecipients && options.sendOnly === "couple"
    ? selectedRecipients as string[]
    : allCoupleRecipients;
  const recoveredLabel = options.record.recoveredFromDraft ? " (Recovered from draft)" : "";
  const recoveredHtmlNote = options.record.recoveredFromDraft
    ? `<p><strong>Source:</strong> Recovered from draft${options.record.recoveryCompletenessNote ? ` · ${escapeHtml(options.record.recoveryCompletenessNote)}` : ""}</p>`
    : "";
  const recoveredTextNote = options.record.recoveredFromDraft
    ? [`Source: Recovered from draft${options.record.recoveryCompletenessNote ? ` · ${options.record.recoveryCompletenessNote}` : ""}`]
    : [];
  const messages: Record<EmailKind, { subject: string; html: string; text: string }> = {
    studio: {
      subject: `${options.testOnly ? "TEST — " : ""}New Questionnaire${recoveredLabel}: ${base.partner1} & ${base.partner2}${base.displayId ? ` (${base.displayId})` : ""}`,
      html: `
        <div style="font-family: Georgia, serif; max-width: 600px; margin: 0 auto; padding: 24px; color: #1a1a1a;">
          <h2 style="color: #b08d57; margin-bottom: 4px;">OAKS Wedding Photography &amp; Films</h2>
          <h3 style="margin-top: 0; font-size: 22px;">${options.testOnly ? "Email delivery test" : `New Couple Submission${escapeHtml(recoveredLabel)}: ${escapeHtml(base.partner1)} &amp; ${escapeHtml(base.partner2)} (${escapeHtml(base.displayId)})`}</h3>
          ${recoveredHtmlNote}
          ${base.detailsHtml}
          ${options.testOnly ? "<p>This is a safe email-delivery test; it did not create a Firebase submission.</p>" : ""}
          <div style="margin-top: 30px;">
            <a href="${escapeHtml(base.dashboardUrl)}" style="display: inline-block; background-color: #1a1a1a; color: #ffffff; padding: 12px 24px; border-radius: 9999px; text-decoration: none; font-size: 15px;">Open Admin Dashboard</a>
          </div>
        </div>
      `,
      text: [
        "OAKS Wedding Photography & Films",
        options.testOnly
          ? "Email delivery test (no Firebase submission was created)."
          : `New Couple Submission${recoveredLabel}: ${base.partner1} & ${base.partner2} (${base.displayId})`,
        ...recoveredTextNote,
        base.detailsText,
        ...(options.testOnly ? ["This test did not create a Firebase submission."] : []),
      ].join("\n\n"),
    },
    couple: {
      subject: `${options.testOnly ? "TEST — " : ""}We received your OAKS Wedding questionnaire, ${base.partner1} & ${base.partner2}`,
      html: `
        <div style="font-family: Georgia, serif; max-width: 600px; margin: 0 auto; padding: 24px; color: #1a1a1a; background-color: #faf8f5;">
          <div style="background: #ffffff; border: 1px solid #e5ddd2; border-radius: 16px; padding: 28px;">
            <p style="color: #b08d57; letter-spacing: 2px; font-size: 12px; text-transform: uppercase; margin: 0 0 8px 0;">OAKS Wedding Photography &amp; Films</p>
            <h2 style="margin: 0 0 12px 0; font-size: 24px; font-weight: normal;">We&apos;ve received your story, ${escapeHtml(base.partner1)} &amp; ${escapeHtml(base.partner2)}</h2>
            <p style="color: #5f5f5f; font-size: 15px; line-height: 1.6;">Thank you for taking the time to share your story, your family, and your vision with us. Your questionnaire responses have been safely saved for our team.</p>
            <div style="margin: 20px 0; padding: 14px 16px; background: #faf7f2; border: 1px solid #e8dfd3; border-radius: 12px; font-size: 13px; color: #4a453e;">
              <div><strong>Reference:</strong> ${escapeHtml(base.displayId)}</div>
              <div><strong>Wedding Date:</strong> ${escapeHtml(base.weddingDate)}</div>
            </div>
            ${options.testOnly ? "<p>This is a test receipt; no Firebase submission was created.</p>" : ""}
            <p style="color: #7a756d; font-size: 13px; line-height: 1.6; margin-bottom: 0;">With warmth,<br /><strong>Team OAKS Wedding</strong></p>
          </div>
        </div>
      `,
      text: [
        `We've received your story, ${base.partner1} & ${base.partner2}.`,
        "Thank you for taking the time to share your story, your family, and your vision with us.",
        `Reference: ${base.displayId}`,
        `Wedding Date: ${base.weddingDate}`,
        ...(options.testOnly ? ["This is a test receipt; no Firebase submission was created."] : []),
        "With warmth, Team OAKS Wedding",
      ].join("\n\n"),
    },
  };

  const requestedKinds = options.sendOnly ? [options.sendOnly] : (["studio", "couple"] as EmailKind[]);
  if (!targetIsAllowed) {
    const result: EmailDeliveryResult = {
      kind: options.sendOnly || "couple",
      recipient: options.onlyRecipient || "(missing recipient)",
      status: "skipped",
      attemptedAt: new Date().toISOString(),
      attempts: 0,
      error: "This recipient is not on the saved submission or configured studio list.",
      runId: options.runId,
    };
    return {
      success: false,
      notified: false,
      coupleReceiptSent: false,
      studio: { sent: false, recipients: [] },
      couple: { sent: false, skipped: true, recipients: [] },
      results: [result],
      errors: [result.error!],
    };
  }
  const resultGroups = await Promise.all(
    requestedKinds.map(async (kind) => {
      if (kind === "studio") {
        return Promise.all(
          studioRecipients.map(async ({ recipient, invalid }) => {
            if (invalid) {
              return {
                kind,
                recipient,
                status: "skipped" as const,
                attemptedAt: new Date().toISOString(),
                attempts: 0,
                error: "Studio alert: invalid address in NOTIFY_EMAILS.",
                runId: options.runId,
              };
            }
            return sendOneEmail(kind, recipient, options, messages[kind]);
          }),
        );
      }

      const dedupedRecipients = uniqueEmails(coupleRecipients);
      if (dedupedRecipients.length === 0) {
        return [{
          kind,
          recipient: "(missing couple email)",
          status: "skipped" as const,
          attemptedAt: new Date().toISOString(),
          attempts: 0,
          error: "Couple receipt: email missing or invalid.",
          runId: options.runId,
        }];
      }
      return Promise.all(
        dedupedRecipients.map((recipient) =>
          sendOneEmail(kind, recipient, options, messages[kind]),
        ),
      );
    }),
  );
  const results = resultGroups.flat();

  const studio = results.filter((result) => result.kind === "studio");
  const couple = results.filter((result) => result.kind === "couple");
  const studioSent = studio.length > 0 && studio.every((result) => result.status === "sent" || result.status === "delivered");
  const coupleSent = couple.length > 0 && couple.every((result) => result.status === "sent" || result.status === "delivered");
  const errors = results
    .filter((result) => result.status === "failed" || result.status === "skipped" || result.status === "bounced")
    .map((result) => result.error || `${result.kind === "studio" ? "Studio alert" : "Couple receipt"}: ${result.status} for ${result.recipient}.`);
  const requiredGroups = options.sendOnly ? [options.sendOnly] : (["studio", "couple"] as EmailKind[]);
  const groupSuccess: Record<EmailKind, boolean> = { studio: studioSent, couple: coupleSent };
  return {
    success: requiredGroups.every((kind) => groupSuccess[kind]),
    notified: studioSent,
    coupleReceiptSent: coupleSent,
    studio: { sent: studioSent, recipients: studio },
    couple: { sent: coupleSent, skipped: couple.some((result) => result.status === "skipped"), recipients: couple },
    results,
    errors,
  };
}

function isAuthorizedParticipant(identity: JWTPayload, record: SubmissionForEmail): boolean {
  const uid = typeof identity.sub === "string" ? identity.sub : "";
  if (!uid) return false;
  if (record.ownerUid === uid) return true;
  return Array.isArray(record.participantUids) && record.participantUids.includes(uid);
}

function sanitizeDeliveryResult(entry: EmailDeliveryResult): EmailDeliveryResult {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entry)) {
    if (value !== undefined) clean[key] = value;
  }
  return clean as unknown as EmailDeliveryResult;
}

export async function persistEmailResultsWithRetry(
  persist: (
    submissionId: string,
    results: EmailDeliveryResult[],
    activePartner?: string,
  ) => Promise<void>,
  submissionId: string,
  results: EmailDeliveryResult[],
  activePartner?: string,
  retryDelaysMs: readonly number[] = [200, 600],
): Promise<{ saved: boolean; error?: string }> {
  const cleanResults = results.map(sanitizeDeliveryResult);
  let lastError: unknown;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    try {
      await persist(submissionId, cleanResults, activePartner);
      return { saved: true };
    } catch (error) {
      lastError = error;
      if (attempt < retryDelaysMs.length) {
        await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]));
      }
    }
  }
  return {
    saved: false,
    error: lastError instanceof Error ? lastError.message : "Could not save email delivery receipt.",
  };
}

async function persistEmailResults(
  submissionId: string,
  results: EmailDeliveryResult[],
  activePartner?: string,
): Promise<void> {
  const db = getEmailAdminFirestore();
  const submissionRef = db.collection("submissions").doc(submissionId);
  const metaRef = submissionRef.collection("adminMeta").doc("main");
  const changedAt = new Date().toISOString();
  const cleanResults = results.map(sanitizeDeliveryResult);

  await db.runTransaction(async (transaction) => {
    const [submissionSnap, metaSnap] = await Promise.all([
      transaction.get(submissionRef),
      transaction.get(metaRef),
    ]);
    if (!submissionSnap.exists) throw new Error("Submission not found while saving email results.");
    const meta = metaSnap.data() || {};
    const prior = Array.isArray(meta.emailDelivery) ? meta.emailDelivery as EmailDeliveryResult[] : [];
    const byKey = new Map<string, EmailDeliveryResult>();
    for (const entry of prior) {
      if (!entry || typeof entry !== "object") continue;
      byKey.set(`${entry.kind}|${normalizeEmail(entry.recipient)}`, sanitizeDeliveryResult(entry));
    }
    for (const entry of cleanResults) {
      byKey.set(`${entry.kind}|${normalizeEmail(entry.recipient)}`, entry);
    }
    const latest = Array.from(byKey.values()).slice(-100);
    const emailFailed = latest.some((entry) =>
      entry.status === "failed" || entry.status === "skipped" || entry.status === "bounced"
    );
    const emailDeliveryStatus = emailFailed ? "failed" : "sent";
    transaction.set(metaRef, {
      emailDelivery: latest,
      updatedAt: changedAt,
    }, { merge: true });
    const priorLookupIds = Array.isArray(submissionSnap.data()?.emailDeliveryLookupIds)
      ? submissionSnap.data()!.emailDeliveryLookupIds as string[]
      : [];
    const lookupIds = cleanResults
      .map((result) => result.messageId)
      .filter((value): value is string => Boolean(value));
    transaction.update(submissionRef, {
      emailNotificationStatus: emailDeliveryStatus,
      emailNotificationUpdatedAt: changedAt,
      emailDeliveryLookupIds: Array.from(new Set([...priorLookupIds, ...lookupIds])).slice(-100),
      ...(activePartner ? { emailNotificationPartnerSlot: activePartner } : {}),
      updatedAt: changedAt,
    });
  });

  const failures = cleanResults.filter((entry) =>
    entry.status === "failed" || entry.status === "skipped" || entry.status === "bounced"
  );
  if (failures.length > 0) {
    const errorCollection = db.collection("submissionErrors");
    await Promise.all(failures.map((entry) =>
      errorCollection.add({
        step: "post_save_notify_email",
        question: entry.kind === "studio" ? "Studio alert" : "Couple receipt",
        errorCode: `email/http-${entry.httpStatus || (entry.status === "skipped" ? "skipped" : entry.status)}`,
        message: (entry.error || `${entry.kind} email ${entry.status}.`).slice(0, 500),
        deviceBrowser: "server",
        timestamp: entry.attemptedAt || changedAt,
        photoCount: 0,
        submissionId,
        ownerUid: null,
        attempts: entry.attempts,
      }),
    ));
  }
}

async function logEmailResultSaveFailure(
  submissionId: string,
  message: string,
): Promise<void> {
  const db = getEmailAdminFirestore();
  await db.collection("submissionErrors").add({
    step: "email_result_persist",
    question: "Email delivery result",
    errorCode: "email/result-save-failed",
    message: `Email delivery results could not be saved after automatic retries: ${trimText(message, 400) || "Unknown Firestore error."}`,
    deviceBrowser: "server",
    timestamp: new Date().toISOString(),
    photoCount: 0,
    submissionId,
    ownerUid: null,
    attempts: MAX_ATTEMPTS,
  });
}

async function loadSubmission(submissionId: string): Promise<SubmissionForEmail | null> {
  const snap = await getEmailAdminFirestore().collection("submissions").doc(submissionId).get();
  return snap.exists ? { id: snap.id, ...snap.data() } as SubmissionForEmail : null;
}

function readBearerToken(req: any): string {
  return trimText(req.headers?.authorization, 4096).match(/^Bearer\s+(.+)$/i)?.[1] || "";
}

function jsonError(res: any, status: number, message: string) {
  return res.status(status).json({
    success: false,
    notified: false,
    coupleReceiptSent: false,
    studio: { sent: false, recipients: [] },
    couple: { sent: false, skipped: true, recipients: [] },
    results: [],
    errors: [message],
  } satisfies NotifyResponseBody);
}

export function createNotifyHandler(dependencies: HandlerDependencies = {}) {
  const verify = dependencies.verifyToken || verifyFirebaseToken;
  const authorizeAdmin = dependencies.authorizeAdmin || isStudioAdmin;
  const load = dependencies.loadSubmission || loadSubmission;
  const persist = dependencies.persistResults || persistEmailResults;
  const logResultSaveFailure = dependencies.logResultSaveFailure || logEmailResultSaveFailure;
  const send = dependencies.send || sendOaksEmails;

  return async function notifyHandler(req: any, res: any) {
    if (req.method !== "POST") return jsonError(res, 405, "Method not allowed.");
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const token = readBearerToken(req);
    if (!token) return jsonError(res, 401, "A verified Firebase sign-in is required.");

    let identity: JWTPayload;
    try {
      identity = await verify(token);
    } catch {
      return jsonError(res, 401, "The Firebase sign-in is invalid or expired.");
    }

    let isAdmin = false;
    try {
      isAdmin = await authorizeAdmin(identity, token);
    } catch {
      return jsonError(res, 503, "Could not verify studio access.");
    }

    const runId = safeRunId(body.notificationRunId);
    const host = trimText(req.headers?.host, 255);

    if (body.testOnly === true) {
      if (!isAdmin) return jsonError(res, 403, "Studio admin access is required for email tests.");
      const testRecipient = trimText(body.testRecipient, 320);
      if (!isValidEmail(testRecipient)) return jsonError(res, 400, "Enter a valid test email address.");
      const record: SubmissionForEmail = {
        id: `test_${runId}`,
        partner1: "Email",
        partner2: "Delivery Test",
        displayId: "TEST",
        weddingDate: "Not applicable",
        email: testRecipient,
        submittedAt: new Date().toISOString(),
      };
      const result = await send({
        runId,
        submissionId: `test_${runId}`,
        record,
        requestHost: host,
        testOnly: true,
        onlyRecipient: testRecipient,
      });
      return res.status(result.success ? 200 : 207).json(result);
    }

    const submissionId = trimText(body.submissionId, 160);
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(submissionId)) {
      return jsonError(res, 400, "A valid submission ID is required.");
    }

    let record: SubmissionForEmail | null;
    try {
      record = await load(submissionId);
    } catch {
      return jsonError(res, 503, "Could not load the saved submission.");
    }
    if (!record) return jsonError(res, 404, "Submission not found.");

    const resendRequested =
      body.resendType === "studio" ||
      body.resendType === "couple" ||
      body.resendType === "both";
    const resendKind = body.resendType === "studio" || body.resendType === "couple"
      ? body.resendType as EmailKind
      : undefined;
    if (resendRequested && !isAdmin) return jsonError(res, 403, "Studio admin access is required to resend email.");
    if (!isAdmin && !isAuthorizedParticipant(identity, record)) {
      return jsonError(res, 403, "This sign-in is not a participant on the submission.");
    }
    const onlyRecipient = body.recipient ? trimText(body.recipient, 320) : undefined;
    if (resendRequested && onlyRecipient && !isValidEmail(onlyRecipient)) {
      return jsonError(res, 400, "Select a valid recipient for the resend.");
    }
    if (onlyRecipient && !resendKind) {
      return jsonError(res, 400, "A recipient can only be selected for one email type.");
    }

    const result = await send({
      runId,
      submissionId,
      record,
      requestHost: host,
      sendOnly: resendKind,
      onlyRecipient,
    });
    const saveOutcome = await persistEmailResultsWithRetry(
      persist,
      submissionId,
      result.results,
      trimText(body.activePartner, 24) || undefined,
    );
    if (!saveOutcome.saved) {
      try {
        await logResultSaveFailure(
          submissionId,
          saveOutcome.error || "Unknown Firestore error.",
        );
      } catch (logError) {
        console.error(
          "Could not log an email-result persistence failure.",
          logError instanceof Error ? logError.message : "Unknown logging error",
        );
      }
      // Emails were already attempted (and may have succeeded). Do not convert a successful
      // send into a false "Needs attention" email failure — return a neutral warning instead.
      const status = result.success ? 200 : 207;
      return res.status(status).json({
        ...result,
        resultSaved: false,
        resultSaveWarning: "Email sent, but the delivery receipt could not be saved yet.",
      });
    }
    return res.status(result.success ? 200 : 207).json({
      ...result,
      resultSaved: true,
    });
  };
}

export interface ResendWebhookPayload {
  type?: unknown;
  created_at?: unknown;
  data?: Record<string, unknown>;
}

export async function applyResendWebhookEvent(
  event: ResendWebhookPayload,
  persistWebhook?: (event: ResendWebhookPayload) => Promise<"updated" | "ignored">,
): Promise<"updated" | "ignored"> {
  if (persistWebhook) return persistWebhook(event);
  const eventType = trimText(event.type, 100);
  if (eventType !== "email.delivered" && eventType !== "email.bounced") return "ignored";
  const data = event.data || {};
  const emailId = trimText(data.email_id, 200);
  if (!emailId) return "ignored";
  const db = getEmailAdminFirestore();
  const changedAt = trimText(event.created_at, 80) || trimText(data.created_at, 80) || new Date().toISOString();
  const nextStatus: EmailDeliveryStatus = eventType === "email.delivered" ? "delivered" : "bounced";

  const submissions = await db.collection("submissions")
    .where("emailDeliveryLookupIds", "array-contains", emailId)
    .limit(1)
    .get();
  if (submissions.empty) return "ignored";
  const submissionRef = submissions.docs[0].ref;
  const metaRef = submissionRef.collection("adminMeta").doc("main");
  await db.runTransaction(async (transaction) => {
    const metaSnap = await transaction.get(metaRef);
    if (!metaSnap.exists) return;
    const meta = metaSnap.data() || {};
    const delivery = Array.isArray(meta.emailDelivery) ? meta.emailDelivery as EmailDeliveryResult[] : [];
    let changed = false;
    const updated = delivery.map((entry) => {
      if (entry.messageId !== emailId) return entry;
      changed = true;
      return {
        ...entry,
        status: nextStatus,
        deliveryEventAt: changedAt,
        ...(eventType === "email.bounced" && data.bounce && typeof data.bounce === "object"
          ? { bounceType: trimText((data.bounce as Record<string, unknown>).type, 100) }
          : {}),
        ...(eventType === "email.bounced"
          ? { error: trimText((data.bounce as Record<string, unknown> | undefined)?.message, 500) || "Resend reported a bounce." }
          : {}),
      };
    });
    if (!changed) return;
    transaction.set(metaRef, { emailDelivery: updated, updatedAt: changedAt }, { merge: true });
    const hasFailure = updated.some((entry) =>
      entry.status === "failed" || entry.status === "skipped" || entry.status === "bounced"
    );
    transaction.update(submissionRef, {
      emailNotificationStatus: hasFailure ? "failed" : "sent",
      emailNotificationUpdatedAt: changedAt,
      updatedAt: changedAt,
    });
  });
  return "updated";
}


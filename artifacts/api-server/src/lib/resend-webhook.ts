import { Webhook } from "svix";
import { applyResendWebhookEvent } from "./email-notifications.js";

function header(req: any, name: string): string {
  const value = req.headers?.[name] ?? req.headers?.[name.toLowerCase()];
  return Array.isArray(value) ? String(value[0] || "") : String(value || "");
}

async function rawBody(req: any): Promise<string> {
  if (typeof req.rawBody === "string") return req.rawBody;
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody.toString("utf8");
  if (typeof req.body === "string") return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export default async function resendWebhookHandler(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ received: false, error: "Method not allowed." });
  }
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  if (!secret) {
    return res.status(503).json({ received: false, error: "Webhook verification is not configured." });
  }

  let body: string;
  try {
    body = await rawBody(req);
  } catch {
    return res.status(400).json({ received: false, error: "Could not read webhook body." });
  }
  const headers = {
    "svix-id": header(req, "svix-id"),
    "svix-timestamp": header(req, "svix-timestamp"),
    "svix-signature": header(req, "svix-signature"),
  };
  let event: { type?: unknown; created_at?: unknown; data?: Record<string, unknown> };
  try {
    event = new Webhook(secret).verify(body, headers) as unknown as typeof event;
  } catch {
    return res.status(400).json({ received: false, error: "Webhook signature is invalid." });
  }

  try {
    const result = await applyResendWebhookEvent(event);
    return res.status(200).json({ received: true, result });
  } catch (error) {
    console.error(
      "Resend webhook processing failed.",
      error instanceof Error ? error.name : "Unknown error",
    );
    return res.status(500).json({ received: false, error: "Webhook processing failed." });
  }
}

import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

const projectId = "oaks-couple-questionnaire";
const keys = createRemoteJWKSet(
  new URL(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
  ),
);

// Preserve the original studio's built-in policy, including Firestore-added admins.
const builtInAdmins = new Set([
  "rahulratna88@gmail.com",
  "mywedding@oakswedding.com",
  "oaksoperations@gmail.com",
]);

export async function verifyFirebaseToken(token: string): Promise<JWTPayload> {
  const { payload } = await jwtVerify(token, keys, {
    algorithms: ["RS256"],
    issuer: `https://securetoken.google.com/${projectId}`,
    audience: projectId,
    requiredClaims: ["sub", "exp", "iat", "auth_time"],
    maxTokenAge: "1h",
  });
  if (!payload.sub || payload.sub.length > 128) throw new Error("Invalid identity");
  return payload;
}

export async function isStudioAdmin(identity: JWTPayload, token: string): Promise<boolean> {
  const provider = (identity.firebase as { sign_in_provider?: string } | undefined)?.sign_in_provider;
  if (provider === "anonymous" || typeof identity.email !== "string") return false;
  const email = identity.email.trim().toLowerCase();
  if (identity.email_verified === true && builtInAdmins.has(email)) return true;
  // Use the caller's token, not an admin service credential. Firestore rules remain
  // authoritative, and a missing/inactive admin record always fails closed.
  const response = await fetch(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/admins/${encodeURIComponent(email)}`,
    {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    },
  );
  if (!response.ok) return false;
  const data = (await response.json()) as { fields?: { active?: { booleanValue?: boolean } } };
  return data.fields?.active?.booleanValue !== false;
}

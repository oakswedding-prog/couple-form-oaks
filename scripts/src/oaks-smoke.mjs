import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

// Never write test couples to the imported, live Firebase project.
// Cloud persistence must be verified separately with an authorized test account.
const origin = process.env.REPLIT_DEV_DOMAIN
  ? `https://${process.env.REPLIT_DEV_DOMAIN}`
  : "http://localhost:80";
const output = "generated-artifacts/oaks-smoke";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: "/repl/tools/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
await context.route("**/firestore.googleapis.com/**", (route) => route.abort());
await context.route("**/identitytoolkit.googleapis.com/**", (route) => route.abort());
await context.route("**/securetoken.googleapis.com/**", (route) => route.abort());
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await page.goto(origin, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: /let.s get to know/i }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: `${output}/welcome-mobile.jpg`, fullPage: true });
  await page.getByPlaceholder("e.g. Maya", { exact: true }).fill("MigrationTest");
  await page.getByPlaceholder("e.g. Leo", { exact: true }).fill("PreviewOnly");
  await page.getByRole("radiogroup", { name: "Who is filling this out?" })
    .getByRole("radio", { name: "Bride", exact: true }).click();
  await page.getByRole("radiogroup", { name: "Your partner's role" })
    .getByRole("radio", { name: "Groom", exact: true }).click();
  await page.locator('input[type="date"]').fill("2027-06-12");
  await page.getByPlaceholder("e.g. maya@example.com", { exact: true }).fill("migration-check@example.com");
  await page.getByRole("button", { name: /Separately, each on our own/ }).click();
  await page.getByRole("button", { name: /I'm MigrationTest/ }).click();
  await page.getByRole("button", { name: "Begin Questionnaire" }).click();
  await page.getByRole("button", { name: /continue/i }).click();
  const partnerMode = page.getByRole("button", { name: "MigrationTest", exact: true });
  await partnerMode.waitFor();
  await partnerMode.click();
  await page.getByRole("button").filter({ hasText: "Fill together on one device" }).click();
  await page.getByRole("button", { name: "Together" }).waitFor();
  await page.getByRole("button", { name: "Together" }).click();
  await page.getByRole("button").filter({ hasText: "Fill separately on own phones" }).click();
  await page.getByRole("button", { name: "MigrationTest", exact: true }).waitFor();
  // Phase 2 adds song preferences and vendor form; new drafts show 24 optional questions.
  await page.getByText("1 of 24").first().waitFor();
  assert.equal(await page.getByPlaceholder("e.g. Honey, Meeru").count(), 0);
  assert.equal(await page.getByPlaceholder("e.g. Captain, Aaru").count(), 0);
  const continueButton = page.getByRole("button", { name: /continue/i }).last();
  assert.equal(
    await continueButton.isEnabled(),
    true,
    "Couples can continue without answering Q1 or uploading a couple photo"
  );
  await page.screenshot({ path: `${output}/question-one-mobile.jpg`, fullPage: true });
  await continueButton.click();
  await page.getByText("2 of 24").first().waitFor();
  // Share menu: WhatsApp/Email links carry the message and a public (non-preview) link.
  await page.getByRole("button", { name: /^Invite PreviewOnly$/ }).first().click();
  await page.getByLabel("Share link").waitFor();
  await page.getByPlaceholder("e.g. 98765 43210 or name@example.com").fill("98765 43210");
  const waHref = await page.getByRole("link", { name: "WhatsApp" }).getAttribute("href");
  assert.match(waHref, /^https:\/\/wa\.me\/919876543210\?text=/);
  const waText = decodeURIComponent(waHref.split("?text=")[1]);
  assert.match(waText, /OAKS Wedding questionnaire/);
  assert.match(waText, /\nhttps:\/\/coupleform-oaks\.vercel\.app\/\?resume=/);
  assert.equal(waText.includes("replit.dev"), false);
  const mailHref = await page.getByRole("link", { name: "Email" }).getAttribute("href");
  assert.match(mailHref, /^mailto:\?subject=/);
  await page.screenshot({ path: `${output}/share-menu-mobile.jpg` });
  await page.keyboard.press("Escape");
  // Reload: the chosen mode ("Separately") must survive, not flip to Together.
  await page.reload({ waitUntil: "networkidle" });
  const resume = page.getByRole("button", { name: /resume/i }).first();
  if (await resume.isVisible().catch(() => false)) await resume.click();
  await page.getByRole("button", { name: "MigrationTest", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Together" }).count(), 0);
  await page.getByText("2 of 24").first().waitFor();
  await page.goto(`${origin}/admin`, { waitUntil: "networkidle" });
  await page.locator('input[type="password"]').waitFor();
  await page.screenshot({ path: `${output}/admin-login-mobile.jpg`, fullPage: true });
  assert.deepEqual(errors, [], "No uncaught browser errors");
  console.log("PASS: mobile welcome, start, Q1 continuation without answers/photos, mode survives reload, admin sign-in gate.");
  console.log("Cloud requests deliberately blocked: no live Firebase records, emails, or uploads created.");
} finally {
  await context.close();
  await browser.close();
}

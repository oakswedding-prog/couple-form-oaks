export default async function handler(req: any, res: any) {
  try {
    const { createNotifyHandler } = await import(
      "../artifacts/api-server/dist/vercel/email-notifications.mjs"
    );
    const notify = createNotifyHandler();
    return await notify(req, res);
  } catch (error) {
    console.error(
      "The email notification function could not start.",
      error instanceof Error ? error.message : "Unknown error"
    );
    return res.status(500).json({
      success: false,
      notified: false,
      coupleReceiptSent: false,
      errors: ["The email notification service is temporarily unavailable."],
    });
  }
}

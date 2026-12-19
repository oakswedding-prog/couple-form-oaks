export const config = {
  api: {
    bodyParser: false,
  },
};

export default async function handler(req: any, res: any) {
  try {
    const { default: resendWebhookHandler } = await import(
      "../artifacts/api-server/dist/vercel/resend-webhook.mjs"
    );
    return await resendWebhookHandler(req, res);
  } catch (error) {
    console.error(
      "The Resend webhook function could not start.",
      error instanceof Error ? error.message : "Unknown error"
    );
    return res.status(500).json({
      error: "The webhook service is temporarily unavailable.",
    });
  }
}

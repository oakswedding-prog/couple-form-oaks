import resendWebhookHandler from "../artifacts/api-server/src/lib/resend-webhook.js";

export const config = {
  api: {
    bodyParser: false,
  },
};

export default resendWebhookHandler;

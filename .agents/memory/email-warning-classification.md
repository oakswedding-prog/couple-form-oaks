---
name: Email warning classification
description: Product rule for distinguishing actual email delivery failures from failures to save delivery results
---
Only persisted provider delivery results with status `failed` or `bounced` should make a submission show red email Needs attention. Failures to save delivery results, browser permission errors, and stale status fields are technical diagnostics only and must not affect the submission badge.

**Why:** The user confirmed that emails can arrive even when Firestore cannot save the delivery result; treating save failures as send failures mislabels successful submissions.

**How to apply:** Derive email badge reasons from trusted server-persisted delivery outcomes, not generic submission error logs or a stale `emailNotificationStatus`. Keep result-persistence diagnostics in the admin error log.

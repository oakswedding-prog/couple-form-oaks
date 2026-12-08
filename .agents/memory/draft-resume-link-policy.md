---
name: Draft resume-link policy
description: OAKS Wedding's inactivity expiry and admin recovery expectations for unfinished questionnaires
---

Unfinished draft links remain active for 90 days after the couple saves or opens the draft. Submission, an admin lock, an admin reset, or 90 days without activity ends the current link. If an unlocked draft's link has expired, admin Copy/Send should issue a new working link while preserving answers. Admins can read saved answers and uploaded photos without editing or submitting the draft.

**Why:** The user explicitly requested a 90-day inactivity window while keeping manual Lock now and Reset link controls.

**How to apply:** Keep link URL expiry metadata, the Firestore expiry timestamp, save/open refreshes, admin Copy/Send, and the read-only draft viewer aligned. Never reactivate a manually locked or reset token.

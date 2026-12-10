---
name: Photo status slot mapping
description: Preserve exact answer-slot associations for failed photo uploads and safe recovery.
---

Persisted photo failures need an exact target, such as a specific Q10 family member or Q14 event. A broad category is not enough to safely restore or replace a photo. For older records without a target, infer one deterministic, single slot and never fan one failure out across multiple answers.

**Why:** Category-only saved statuses made some replacements no-ops and could apply one Q14 photo to every event.

**How to apply:** When changing photo status persistence, review, resume, or repair flows, keep the answer slot attached to each status and verify that replacements touch only that slot.

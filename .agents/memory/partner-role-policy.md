---
name: Partner role policy
description: The source of truth for partner roles and compatibility with older questionnaire records.
---

Use each person's saved role assignment and optional custom label as the source of truth for new questionnaire and generated-document wording. Do not infer roles from partner order, names, or photos. Keep the existing partnerA/Bride and partnerB/Groom fallback only for older records without saved roles; do not automatically rewrite or migrate those records.

**Why:** The user requires new couples to assign roles explicitly and requires existing submissions, answers, photos, and roles to remain unchanged.

**How to apply:** When adding role-specific labels or generated output, read the saved role map and custom labels. Preserve historical fallback behavior for records that have no role map, and only change an older record's roles after the couple explicitly edits them.

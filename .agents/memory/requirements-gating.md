---
name: Requirements gating
description: how new mandatory minimums are scoped
---
The original minimums apply from requirementsVersion 2, while later behavior changes must use their own version gate. Version-2 drafts keep their former link, notes, and event rules; only new version-3 drafts get strict web-link validation, optional wardrobe notes, upload-status-aware photo counts, and requirements for every active decor event. APPLY_NEW_REQUIREMENTS_TO_EXISTING remains the explicit override.

**Why:** the user specified that existing drafts and sent submissions retain their prior behavior. A single “version 2 or newer” gate would silently change existing version-2 records.

**How to apply:** use `usesNewRequirements(answers)` for the original version-2 rules and a separate latest-version gate for later rule changes. Local-restore paths must also restore fillMode/activePartner or the header shows Together.

Question 10 requires at least five named people per partner, with one photo and a relationship for each, including existing drafts.

**Why:** the user confirmed five people per partner after showing an existing draft accepting only one entry for the second partner.

**How to apply:** enforce this question's rule independently of requirementsVersion. Separate mode requires only the active partner's five people; Together mode requires both partners' five people.

Q10 family-tree uploads and written notes are optional. Their absence or upload failure must not block review or submission; they do not count toward the five VIP photos.

**Why:** the user emphasized that only the VIP-list photos are a submission criterion.

**How to apply:** keep tree uploads and notes outside mandatory-step and send gates, while retaining any optional tree images that finished uploading.

For the 24-question flow, the outfit question (display Q10, not the older Q10 VIP question) needs at least one image per partner for each added event, not three images across events.

**Why:** the user specified that one image is enough for each event and that adding another event requires at least one image for it.

**How to apply:** apply this to returning and new 24-question drafts, preserve older questionnaire rules, and keep Continue and submission checks consistent.

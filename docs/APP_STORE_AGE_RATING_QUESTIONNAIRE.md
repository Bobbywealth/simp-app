# SIMP age-rating submission checklist

SIMP is intended for adults 18+. Apple's [November 2026 descriptor update](https://developer.apple.com/news/?id=yxkh08us) sets a minimum 18+ age rating for apps that include Dating and Relationships. Earlier OS versions can display older rating categories; use the current App Store Connect questionnaire rather than copying historical 17+ answers.

- Declare Dating and Relationships.
- Declare user-generated content, messaging/chat and any live broadcasting enabled in the submitted app.
- Declare the implemented account age assurance, moderation, report/block mechanisms and other applicable controls accurately. The app requires an adult birth date, age confirmation, verified email, approved public profile photo, current agreements and profile completion before gated interactions; this is not government-ID or verified real-life attendance for all members.
- Review actual permitted and observed content, including user plans, photos, chats and live video. A category named Drinks may include alcohol references; do not claim none by default. Answer violence, profanity, mature themes, nudity, substances and similar questions according to actual content and the current form, rather than guessing frequency.
- Verify device permission and data inventory against the exact build for privacy/location declarations. Do not assert no precise location or no tracking without confirming shipped SDKs and feature paths.
- Confirm the resulting age rating/region-specific descriptors and minimum age in the EULA, Terms and store listing. If policy requires a higher age rating, use the official [rating management guidance](https://developer.apple.com/help/app-store-connect/manage-app-information/set-an-app-age-rating).

This checklist is not a completed App Store Connect declaration. Only an authorized release operator should submit after verifying each answer.

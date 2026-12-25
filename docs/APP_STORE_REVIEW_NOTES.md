# SIMP App Review notes — draft and acceptance checklist

Do not submit automatically. Apple rejected SIMP in October 2026 on the differentiation question; the owner reported it appeared too similar to existing dating apps. Confirm the exact notice and submitted binary in App Store Connect. Apple's current [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) 4.3(b) require a meaningfully different or improved dating experience, and 2.1 requires functional reviewer access.

## Proposed notes for Apple (after verification)

Hello App Review team,

SIMP is a plans-first dating app for adults. Rather than asking people to swipe and figure out what to do afterward, the main Plans area lets members choose an upcoming shared experience or host one. A host reviews requests and approves guests. Approved participants can access private logistics and group chat. After a plan's scheduled start, the private See Again feature lets participants independently express interest in another participant; when both select each other, it creates a match.

Please start with Plans, open a review fixture, request a spot, and view its status under My Plans. Once an approved fixture is provided, inspect the private group chat and logistics. A controlled post-plan fixture demonstrates private mutual See Again. Direct messaging for existing matches remains available. New connections are based on shared plans and private mutual See Again; the profile-swiping feature is retired for every member and old clients cannot create new swipe records.

The app uses adult account requirements, verified email, approved public profile photos, current legal confirmations and a complete profile before member interactions. Account safety features include reporting, blocking, signing out and requesting account deletion in Settings. There are no paid app subscriptions or in-app purchases.

Reviewer credentials are supplied in App Store Connect's private sign-in fields. Review fixture content is synthetic and segregated from normal members. Use only the exact fixture IDs and steps separately supplied once the review environment has been tested.

Privacy https://mysimp.com/privacy/
Safety https://mysimp.com/safety/
Support https://mysimp.com/support/

## Required reviewer readiness — presently NOT certified

- [ ] Privately rotate the reserved reviewer credential, verify successful sign-in to the exact signed build, and ensure backend access remains enabled throughout review. No passwords in source or screenshots.
- [ ] Prepare a controlled, clearly marked review-audience host and guest workflow with an upcoming plan, pending and approved requests, and a past scheduled plan eligible for See Again. Existing reserved reviewer account alone does not demonstrate both sides; do not assume a second usable account or approval fixture exists.
- [ ] Show host publish → request → host approve → guest confirmation → venue visibility/group chat. Pending users must not receive private logistics. Exercise cancellation/withdraw, block and report, and account restrictions.
- [ ] Confirm old Discover and Explore links land on Plans, no new swipe controls appear, and old client swipe POST receives 410 without creating any record. Existing matches/chat and account safety remain accessible.
- [ ] Demonstrate mutual See Again with two eligible synthetic participants, no claim of verified physical attendance, no automatic match from one-sided interest.
- [ ] Confirm review IDs, user steps, expected UI and actual outcome. Keep sample content isolated from ordinary users and do not send test notifications to real members.
- [ ] Verify sign-in with Apple on a physical iPhone if enabled, native notifications if enabled, live video/audio and permission handling if enabled, and account deletion. Do not claim provider delivery or device tests before observing them.
- [ ] Capture actual device screenshots emphasizing Plans, My Plans, approval, private coordination, See Again and reporting/settings. Do not use fictitious user activity or hidden reviewer-only bypass.
- [ ] Verify support/safety/privacy/terms links, actual privacy labels and current age rating. Do not promise moderation response times or identity verification beyond actual documented operations.
- [ ] Record exact commit, signed build version, native OS/device and test outcome. Verify App Store Connect/TestFlight upload before any submission.

## Current signed-artifact evidence

The previously successful signed iOS workflow (commit `70e068931ac6a7b6e21eb7c5e28d7c5eca40b042`, [run 50965971696](https://github.com/Bobbywealth/simp-app/actions/runs/50965971696)) exported an artifact. TestFlight upload was skipped; it is not evidence of a device install, accepted review, or current implementation. Do not assume Apple has received the post-October plans-first product or the current fixes. See the release checklist.

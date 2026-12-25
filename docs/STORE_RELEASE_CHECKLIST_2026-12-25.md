# SIMP release evidence and open gates — 2026-12-25

This supplements historical release notes, not a certification of production readiness. Do not submit a store build until the owner and release operator have verified the gates below. Do not use real member accounts for release tests.

## Verified baseline

- GitHub commit `70e068931ac6a7b6e21eb7c5e28d7c5eca40b042`: signed [Android](https://github.com/Bobbywealth/simp-app/actions/runs/50965971567) and [iOS](https://github.com/Bobbywealth/simp-app/actions/runs/50965971696) workflow runs concluded success and exported artifacts; general CI [passed](https://github.com/Bobbywealth/simp-app/actions/runs/50965971776). This is not an install, provider delivery test, store submission or approval.
- Source versions: Android 0.3.2/versionCode 7, target API 36; iOS 0.3.1/build 6, app deployment target 16.0. The iOS run identifies the macos-26-arm64 image but does not expose the actual selected SDK or Xcode version in its old log. The proposed workflow logs the actual selected toolchain and archive SDK/version before export. These must be checked on the next build.
- TestFlight upload was skipped in the successful run. Store dashboard status and actual published versions remain unverified.

## Store release requirements (checked 2026-12-25)

- Apple: currently Xcode 26+ and iOS 26+ SDK for uploads; upcoming April 2027 requirement is iOS SDK 27+ and deployment target iOS 15+. See [current SDK minimum](https://developer.apple.com/support/upcoming-requirements/requirement-20260428a/) and [submitting requirements](https://developer.apple.com/app-store/submitting/). Verify archived build metadata, age-rating questionnaire, privacy and accessibility disclosures, and accurate review credentials.
- Google: target API 36 in source; current target-SDK requirements are documented [here](https://developer.android.com/google/play/requirements/target-sdk). Verify the actual signed artifact and Play Console state, including dating-app [minor access restriction](https://support.google.com/googleplay/android-developer/answer/16302250) and [child-safety standards](https://support.google.com/googleplay/android-developer/answer/14747720), with functioning reporting mechanisms and accountable contact. In-app age gate is not a substitute for Play Console restriction.
- Before submission both stores need public Support, Safety, Privacy and Terms links, verified account deletion and review-account isolation. Confirm the accuracy of published moderation response-time claims and actual staffing/contact coverage; never assert a service level we cannot deliver.

## Required controlled end-to-end checks (not run)

- iPhone and Android clean install/upgrade: sign up with verified mailbox, sign in, secure token restore/refresh, logout/relogin, account deletion and reinstallation. Test Apple sign-in only once configured; verify error and recovery paths.
- Native push on Wi-Fi and cellular (foreground, background, terminated, locked, denied, enabled, token refreshed, account switched). Verify APNs/FCM registration and actual delivery, notification deep links and removal on logout. Web push with separate subscription and explicit permission. Missing/malformed provider must not destroy valid subscriptions.
- LiveKit real two-device host/viewer: video and audio, permission denied, mute/unmute, camera flip, switch network mid-stream, reconnect, leave, end, moderation removal and forced end. Verify no ghost listing before successful publication or after failure, no camera/microphone left on, no room or chat access following blocks or ineligibility changes. Server currently creates LIVE before publishing; a pending-to-published handshake remains a launch blocker.
- Verify verified-email delivery/reset, Apple auth and error reporting configuration. A readiness flag is not proof of provider delivery. Missing legacy TURN is not itself failure for an exclusively LiveKit flow; real cellular/Wi-Fi NAT traversal is required.
- Run the release from exact approved commit, verify signed artifacts, submit in test tracks only with explicit release approval. Actual moderation operations, privacy disclosures and store approvals are separate gates.

Record device/OS, commit and artifact, UTC time, expected versus observed behavior, and evidence for each test. Keep sensitive data out of logs and test evidence.

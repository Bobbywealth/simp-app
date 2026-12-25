# Web push security and supported providers

Browser subscriptions carry user-supplied endpoint URLs; they must never turn
the notification service into an arbitrary outbound HTTP client.

The service accepts only known exact HTTPS hosts with documented push paths:
- Chrome/Chromium Firebase: `fcm.googleapis.com/fcm/send/` ([Chrome developer docs](https://developer.chrome.com/blog/push-notifications-on-the-open-web)).
- Historical Chrome GCM: `android.googleapis.com/gcm/send/` ([Chrome developer docs](https://developer.chrome.com/blog/web-push-interop-wins)).
- Firefox: `updates.push.services.mozilla.com` ([Mozilla VAPID docs](https://blog.mozilla.org/services/2016/04/04/using-vapid-with-webpush/)).
- Safari and iOS Home Screen web apps: `web.push.apple.com` ([Apple developer docs](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers), [WebKit provider hostname reference](https://bugs.webkit.org/show_bug.cgi?id=247128)).

Unverified dynamic WNS/Edge and other endpoints are disabled until an exact
provider-host policy and real-device compatibility check is documented.
No wildcard or arbitrary URL is permitted. HTTPS uses the exact approved
hostname with checked public addresses supplied directly to TLS resolution.
The installed web-push transport uses HTTPS request and rejects redirects.
Unknown provider config does not deactivate valid tokens. Stored endpoint
must agree with the actual subscription endpoint before any outbound call.

Browser subscriptions remain owned by their original member and authenticated
refresh-session family. Existing subscriptions are not modified on migration,
but legacy unbound subscriptions must explicitly re-enable notifications.
Foreign subscription conflict requires local unsubscribe and a fresh
provider endpoint, not silent database ownership reassignment. Logout
revokes that family and unsubscribes the browser; native device tokens remain
separate. Provider delivery failure is not proof of successful unsubscribe.
Lockscreen notification text is generic; private details are read after
authentication in the app.

Required before release: real Chrome, Firefox and Safari iOS/macOS browser
device tests for opt-in, deny, logout, account switching, expired session,
notification delivery and click-through. Test an active Edge endpoint before
adding it to the allowlist. No real provider calls are part of unit or
synthetic database tests.

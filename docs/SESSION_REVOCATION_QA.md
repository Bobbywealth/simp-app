# Session revocation safety

Every bearer access request now checks the signed account and session-family
identity against current account status/role and a live, unexpired refresh
family. Old access tokens without a family return 401; a valid legacy refresh
can rotate to a current family-bearing token. This avoids forcing unaffected
active sessions out. Revocation locks the User row, then family advisory
locks shared with native push registration. Explicit logout, logout-all,
password reset, session revoke, account moderation and deletion cannot be
undone by the concurrent-refresh grace path. Parallel legitimate refreshes
are serialized and still succeed while the family is live.

The existing `reuseDetectedAt` marker also signifies explicit family
invalidation on ancestors (not proof of stolen credentials). Earlier rotation
timestamps remain unchanged. Native device tokens are deactivated when the
revoked account/device has no surviving session; web-push family binding is
separate. Login/change-password recheck the password revision under the account
lock. Password reset invalidates unused Apple merge tokens; atomic Apple link
consume/link issuance and social-only password provenance are separate work.

Socket handshake and member packet checks use the live session family, and
local revoked-family rooms disconnect immediately. Other replicas are
rechecked on events plus the existing batched 30-second sweep. A request that
was already authorized before revocation may finish; this does not revoke
already-issued external LiveKit media tokens.

## Disposable actual API fixture
Run from `backend` only against a fresh loopback PostgreSQL database named
`simp_session_test` with `NODE_ENV=test`, test-only JWT secrets,
`EMAIL_PROVIDER=disabled`, `PUSH_PROVIDER=disabled`, and no LiveKit, analytics or
Sentry provider configured. Apply the schema in that disposable database only,
then `node --import tsx scripts/session-revocation-fixture.ts`. The script
refuses other database names/hosts, real providers and populated user tables.
It exercises actual API routes, legitimate parallel refresh, reset/logout
races, family-specific revocation, native token binding and legacy recovery.
Existing member HTTP and Socket.IO synthetic fixtures also create valid session
families and verify revoked-family socket disconnection.

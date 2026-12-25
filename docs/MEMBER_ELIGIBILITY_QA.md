# SIMP member eligibility: QA and rollout

Member features now require a verified email, legitimate adult DOB (18–100,
per existing profile rules), explicit age confirmation, acceptance of both
current-effective legal documents and live profile completeness (name, bio,
city, at least one APPROVED public photo, three interests, prompt). Pending photo review can complete onboarding but cannot access member features. Moderator selfie verification remains
optional. Peer queries also enforce eligibility and reserved demo audience.

## Synthetic HTTP fixture
Use a fresh local PostgreSQL database named exactly `simp_eligibility_test`.
Run the schema setup in that disposable DB only, then:
```
cd backend
export NODE_ENV=test DATABASE_URL=postgresql://fixture@127.0.0.1:55440/simp_eligibility_test
export JWT_ACCESS_SECRET=fixture-only-access-secret-32-characters
export JWT_REFRESH_SECRET=fixture-only-refresh-secret-32-characters
export IP_HASH_SECRET=fixture-only-ip-hash-secret
export EMAIL_PROVIDER=disabled PUSH_PROVIDER=disabled LIVEKIT_RECORDING_ENABLED=false
export LIVEKIT_URL=https://example.invalid LIVEKIT_API_KEY=fixture-key
export LIVEKIT_API_SECRET=fixture-secret-32-characters-0000
npx prisma db push --skip-generate
node --import tsx scripts/member-eligibility-fixture.ts
```
This refuses non-loopback DBs, populated user tables, enabled provider
delivery or a real LiveKit URL. It uses fake accounts and tests HTTP routes.
No actual provider is contacted; a LiveKit JWT is signed locally only.
With frontend dependencies installed, run `node --import tsx scripts/member-eligibility-socket-fixture.ts` immediately after the HTTP fixture in the same disposable database. It checks real Socket.IO handshake rejection, demo-room separation, viewer join/leave and revocation before a message can be saved.

## Demo/reviewer setup
The ordinary Prisma seed is now local-only and limited to reserved
`@simp-seed.demo` fictional profiles. It supplies current fixture document
records only for these local synthetic users. Do not run it in production.
The existing production testing-pool script is additive, and existing
fixtures lacking current legal records will be hidden by the eligibility gate.
Do not backfill age/legal consent on behalf of real or reviewer accounts.
The reviewer signs in, sees the legal modal, explicitly accepts the current
documents and completes their own profile. A separately approved synthetic-only
fixture refresh can be performed for non-loginable reserved demo hosts; never
mix demo/test and real member pools.

Already-issued LiveKit participant tokens are not remotely revoked by this
gate. New tokens and socket joins require current eligibility, and connected
Socket.IO members are rechecked on actions plus a 30-second batched sweep.

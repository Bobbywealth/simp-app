# iOS Build via GitHub Actions

This document covers the one-time setup for building signed SIMP .ipa files
in CI without needing a local Mac. After setup, manually dispatch a signed build from the approved `main` commit with explicit version and build inputs. The workflow produces a signed IPA and verification receipt, not a store upload.

The build runs on the GitHub-hosted `macos-latest` runner. The
`Bobbywealth/simp-app` repo is public, so macOS runner minutes are free.

## Required GitHub signing secrets (4 total)

Add these at **Repo → Settings → Secrets and variables → Actions → New
repository secret**:

| Secret name | What it is | Where to get it |
|---|---|---|
| `APPLE_TEAM_ID` | 10-character Apple Developer Team ID | developer.apple.com → Membership |
| `APPLE_DIST_CERT_BASE64` | base64 of the `.p12` cert | `base64 ios_dist.p12 > cert.p12.b64` |
| `APPLE_DIST_CERT_PASSWORD` | The `.p12` export password | Whatever you set when exporting |
| `APPLE_PROVISION_PROFILE_BASE64` | base64 of the `.mobileprovision` | `base64 SIMP_App_Store.mobileprovision > provision.b64` |

The optional automatic TestFlight upload hook has been removed. Existing upload credentials and variables are not used by these workflows; no new upload credentials are needed.

## One-time Apple-side setup

If you already have an Apple Distribution cert + App Store provisioning
profile for `app.simp.client`, you can skip straight to **Generating the
base64 files**. Otherwise:

### 1. Create a Certificate Signing Request (CSR) on your Mac

```bash
cd ~/Desktop
openssl genrsa -out ios_dist.key 2048
openssl req -new -key ios_dist.key -out ios_dist.csr \
  -subj "/CN=Bobby Wealth/emailAddress=bobby@wolfpaqmarketing.com"
```

Keep `ios_dist.key` somewhere safe. You'll need it again when the cert
expires (Apple Distribution certs last 1 year).

### 2. Create the Apple Distribution certificate

1. Open developer.apple.com → **Certificates, Identifiers & Profiles**.
2. Click the `+` button.
3. Pick **Apple Distribution** (under the Production section).
4. Upload `ios_dist.csr` when prompted.
5. Download the resulting `.cer` file.
6. Double-click the `.cer` to add it to your Mac's Keychain.
7. Open **Keychain Access** → search for the cert by your team name →
   right-click → **Export...** → save as `.p12` with a password.

### 3. Confirm the App ID exists

developer.apple.com → **Identifiers** → confirm `app.simp.client` exists.
Required capabilities: **Push Notifications**, **Sign in with Apple**.

If you need to create it, the format is:
- Description: `SIMP Dating`
- Bundle ID: `app.simp.client` (Explicit)
- Capabilities: enable Push Notifications + Sign in with Apple

### 4. Create the App Store provisioning profile

1. Profiles → `+` → Distribution → **App Store** → Next.
2. Select App ID `app.simp.client` → Next.
3. Select the Apple Distribution cert from step 2 → Next.
4. Name: `SIMP App Store` → Generate.
5. Download the `.mobileprovision` file.

### 5. Generate the base64-encoded files

```bash
cd ~/Desktop
base64 ios_dist.p12 > ios_dist.p12.b64
base64 SIMP_App_Store.mobileprovision > provision.b64
```

Copy the contents of each `.b64` file (no newlines, single line of base64)
into the matching GitHub secret.

## Triggering an explicitly versioned release build

1. In App Store Connect, confirm the intended app version train and highest used build for that train (including TestFlight and already allocated/generated signed artifacts). Repository fallback build `6` is not proof of the store state.
2. From Actions → iOS Build → Run workflow, select approved `main`. Enter the exact selected `release_version` in three-part numeric format (`1.0.0` for the 1.0 train after confirming it), `highest_used_build` as the verified integer floor, and a strictly larger integer `release_build`. Observed previous signed artifacts establish a conservative floor of 6 for iOS and 7 for Android; these are not proof of the highest store build. Resolve any historical non-integer builds manually first.
3. The workflow passes version/build explicitly to Xcode, verifies archive and exported IPA identity/version/SDK/signature, and disables export's automatic renumbering. Download the versioned `simp-ios-<version>-build-<number>-<run>-<attempt>` artifact and verify the receipt contains the approved source commit, version/build, API endpoint and SHA-256. A new submission needs a fresh verified unused build. A retry of the same intended unsubmitted build can reuse its number only after confirming it has not been consumed.

No push triggers signed release builds; normal CI remains on pushes. Jobs are serialized per platform but the workflow cannot independently verify the operator-supplied store/build floor. It never uploads, submits or releases an app.

## Android releases

Actions → Android Build → Run workflow uses the same explicit inputs; the highest used build must cover all Play tracks and previously allocated versionCodes across all versions (maximum 2,100,000,000). Gradle uses the selected version and code; the workflow verifies JAR signing against the configured upload certificate, validates the bundle, inspects its actual base manifest with pinned official bundletool and saves the AAB plus receipt. Verify Play Console upload key/store state separately. No Play upload is performed.

## Manual upload to App Store Connect (after release approval)

Download the verified IPA and receipt and use Transporter on a Mac with the authorized Apple account. Confirm the correct app, version and new unused build in App Store Connect before delivery. Do not submit until the owner and release operator have approved the exact artifact, verified device/review gates and confirmed the store state. Successful signing does not imply store acceptance.

## Cert rotation (every 12 months)

Apple Distribution certificates expire yearly. When the cert expires, all
builds will fail with `SecKeychainItemCopyAccess: ... The specified item
could not be found in the keychain` or similar.

To rotate:
1. Generate a fresh `.cer` from the existing `ios_dist.key` (re-upload the
   same CSR — Apple will reissue the cert).
2. Re-export to `.p12` with a fresh password.
3. Re-encode as base64, replace `APPLE_DIST_CERT_BASE64` and
   `APPLE_DIST_CERT_PASSWORD` secrets.
4. Re-create the App Store provisioning profile linked to the new cert,
   replace `APPLE_PROVISION_PROFILE_BASE64`.
5. Next workflow run will use the new cert.

**Tip:** Add a calendar reminder for ~11 months out to start the rotation.

## Troubleshooting

### "No signing certificate found"

The .p12 didn't import. Check:
- Password matches what you set in Step 2 of the Apple setup.
- The base64 file has no newlines / wrapping artifacts.

### "Provisioning profile doesn't include signing certificate"

The cert in the profile doesn't match the cert in the .p12. Either:
- Recreate the profile from the current cert.
- Or re-export the .p12 from the cert that's already in the profile.

### "bundle format is ambiguous" / "expected a single .ipa"

The archive step succeeded but the export step failed silently. Check the
ExportOptions.plist — usually a missing or wrong `provisioningProfiles`
entry.

### The build is slow (>15 min)

First build downloads Xcode 16 (~2 GB) and CocoaPods caches. Subsequent
runs are faster. If consistently slow, check the Actions log for pod
install hangups — sometimes a `pod repo update` resolves it.

## How it works

The workflow:
1. Checks out the repo, installs Node deps, typechecks, builds the Vite
   web bundle.
2. Runs `npx cap sync ios` to copy the built web bundle into the iOS
   project.
3. Installs CocoaPods dependencies (cached after first run).
4. Creates a temporary macOS keychain, imports the .p12 cert, installs
   the provisioning profile.
5. Runs `xcodebuild archive` to produce a signed `.xcarchive`.
6. Runs `xcodebuild -exportArchive` to produce the final `.ipa`.
7. Checks the final IPA metadata and signature, and uploads the IPA and receipt as workflow artifacts only.

The workflow never logs secret values. The .p12 and .mobileprovision files are removed at the end of the job in a `cleanup` step.

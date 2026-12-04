# Google Play submission: HoundStack for Android

Rewritten 2026-10-03 as a checklist; listing copy updated 2026-10-07. **The Play
Console app exists, and internal testing has accepted versionCodes 1
(2026-10-07) and 2 (2026-10-08).** Every code-side piece is now done and tested; what is
left needs the owner's accounts, a key only the owner should hold, or a phone.

This is the Android counterpart to `docs/app-store-submission.md`. Where the
two agree this file points there; where Play differs, the difference is the
section. The build history (what `cap add android` produced, the first emulator
run, the FCM crash) is in `docs/android-generated.md`.

Package name (`applicationId`): **`consulting.thenorth.houndstack`**, from
`appId` in `capacitor.config.ts`. It is permanent on Play the moment the first
bundle is uploaded.

---

## 1. What is done in code

| | where | proof |
|---|---|---|
| Release signing read from outside the repo, applied only when present | `android/app/build.gradle` (header comment) | `tests/an-android-release-signed-with-nothing-in-the-repo.test.ts` |
| `keystore.properties`, `*.jks`, `*.keystore` ignored; template provided | `.gitignore`, `android/keystore.properties.example` | same test, which also checks `git ls-files` |
| versionCode explicit, one committed number, bump script | `android/version.properties`, `npm run android:bump` | same test |
| One command to a signed `.aab` | `npm run android:bundle` | prints `Signed: yes` or `Signed: NO` |
| Signed `.aab` built in CI as a run artifact (uploaded to Play too, once the optional Play credential is set), key from secrets only | `.github/workflows/android-release.yml` (see §7) | same test; the workflow itself fails on an unsigned bundle |
| google-services plugin applied only when `google-services.json` exists | `android/app/build.gradle` (Capacitor template, verified) | builds without it |
| Push registration skipped when Firebase is absent (it would crash) | `FCM_CONFIGURED`, `src/lib/native-build.ts` | `tests/an-android-notification-drawn-as-a-white-square.test.ts` |
| Monochrome status-bar icon, accent colour, a named channel | `res/drawable/ic_stat_notification.xml`, manifest meta-data, `ANDROID_PUSH_CHANNEL` | same test |
| **Notification taps that carried a link did nothing** (fixed) | `fcmMessageFor` in `src/lib/push.server.ts` | `tests/every-android-notification-went-to-a-decommissioned-endpoint.test.ts` |
| App Links for staff pages, verified by `assetlinks.json` | manifest intent filter, `src/lib/android-app-links.ts`, `initAppLinks` | `tests/an-android-link-opens-the-app-only-where-it-should.test.ts` |
| `/.well-known/assetlinks.json` served, 404 until a real fingerprint exists | `src/routes/[.]well-known.assetlinks[.]json.ts` | same test |
| Back button: closes the open sheet or dialog first, then history, then backgrounds from a start screen | `handleBackButton` in `src/lib/native.ts` | `tests/the-android-back-button-closes-before-it-leaves.test.ts` |
| Play-size screenshots: phone 1080x1920, 7" and 10" tablet | `tests/viewports/play-store-screenshots.spec.ts`, `npm run screenshots:play` | asserts each PNG's pixel size and 9:16 |
| No HoundStack purchase inside the binary | `STORE_PLATFORMS = {ios, android}`; plan-picker stub swapped by `NATIVE_BUILD`, which Android shares | see §5 |

### The tap bug, because the first real user would have found it

`fcmMessageFor` sent `click_action: "FCM_PLUGIN_ACTIVITY"` on every
notification that carried a link. That string is the cordova-plugin-fcm
convention: it makes a tap fire an intent with that action, and only an
activity declaring that action can receive it. Nothing in this app declares
it, so a tap on "your route changed" resolved to no activity and did nothing.
`click_action` is no longer sent; the tap launches `MainActivity`, Capacitor
turns it into `pushNotificationActionPerformed`, and `initPushDeepLinks`
routes the `url` from `data`. The web icon URL (`/pwa-192.png`) is no longer
passed as an Android drawable name either.

### Which links open the app

Staff pages only, listed in `src/lib/android-app-links.ts` with the reason for
every exclusion. Kept in the browser: everything a customer is sent (`/pay`,
`/portal`, `/q`, `/track`, `/lead`, `/signup`, `/unsubscribe`), everything that
buys HoundStack (`/billing`, `/settings/billing`, `/settings/addons`, which the
binary hides by store rule), and `/auth`, which is the **web** OAuth redirect
target: claiming it would hand a web sign-in to the app mid-flow on any phone
that has it. Android before 15 cannot exclude a path inside a claimed prefix,
so Settings is claimed page by page. The test fails if a new route is in
neither list.

### The back button

1. An open dialog, sheet, drawer, popover or menu closes (Escape, which every
   Radix layer and the two hand-rolled panels honour). A dialog that refuses
   to close keeps the screen; one that ignores Escape (the guided tour) does
   not trap the user.
2. Otherwise, back one history entry, unless on a start screen.
3. Start screens (`/`, `/auth`, the sign-in steps, `/dashboard`, `/my-day`,
   `/routes`, `/platform`, a portal home) and an empty history send the app to
   the background (`minimizeApp`, never `exitApp`).

Start screens are a list because after sign-in the history behind the
dashboard is `/auth`, which bounces a signed-in user straight back: "back"
looked dead on the screen people press it most. Accepted cost: an owner who
opens `/routes` from the dashboard leaves the app on back, because `/routes`
is a dispatcher's start screen.

---

## 2. Owner checklist, in order

Each step says what it unblocks. Steps 1 to 4 can happen today.

1. **Create the Play Console developer account** (one-time USD 25; identity
   verification can take days). Choose an **organization** account for The
   North Consulting (needs a D-U-N-S number), not personal: new personal
   accounts must run a 14-day closed test with at least 12 testers before
   they can publish to production. *Unblocks everything.*

2. **Create the app** in Play Console: name `HoundStack: Pet Business App`, default language
   English (United States), App, Free. Accept the declarations.

3. **Generate the upload key**, once, outside the repo directory:

       keytool -genkeypair -v -keystore ~/keys/houndstack-upload.jks \
         -keyalg RSA -keysize 2048 -validity 10000 -alias upload

   Store the `.jks` and both passwords in your password manager as well. With
   Play App Signing a lost upload key is recoverable (a reset request), but it
   costs days. Then `cp android/keystore.properties.example
   android/keystore.properties` and fill in the four values. Never commit it.

4. **Firebase, for push.** Steps 1-3 done 2026-10-07: project
   `houndstack-thenorth` (number 365671572406), Android app
   `consulting.thenorth.houndstack` registered as "HoundStack Android", FCM API
   (V1) enabled, legacy API disabled, and `google-services.json` committed.
   1. ~~console.firebase.google.com > Add project (or reuse one) > HoundStack.~~
   2. ~~Add app > Android > package name `consulting.thenorth.houndstack`,
      nickname HoundStack Android. The SHA-1 is optional (FCM does not need it).~~
   3. Download `google-services.json` and place it at
      `android/app/google-services.json`. It is not a secret (its API key is
      restricted to this package), and committing it is the normal choice so
      every build gets push. `FCM_CONFIGURED` switches push registration on at
      the next `build:native` with no code change. Place it **before** building:
      a binary built without it has push registration compiled off.
   4. Project settings > Service accounts > Generate new private key. Paste the
      whole JSON into the server environment as **`FCM_SERVICE_ACCOUNT`**
      (hosting secrets, not the repo). `src/lib/push.server.ts` reads it;
      until it is set, Android sends are skipped quietly.

5. **Build the bundle.** From 2026-10-18 the usual way is CI: Actions >
   Android release > Run workflow, which builds, signs and checks the
   signature, and leaves the bundle in the run's artifacts as
   `houndstack-<versionName>-<versionCode>.aab` to upload by hand in step 6.
   Setup and the versionCode scheme are in §7. The local path below still
   works, for a build that should not go through CI:

       npm run android:bump      # skip for the very first upload (versionCode 1)
       npm run android:bundle    # build:native, cap sync android, gradle bundleRelease

   Output `android/app/build/outputs/bundle/release/app-release.aab`, and the
   script prints `Signed: yes`. Needs JDK 21 and the Android SDK; see the
   header of `android/build-debug.sh`. Commit the bumped
   `android/version.properties` with the release, so the number in git is the
   number on Play. Every upload to any track needs a higher versionCode.
   Once CI has uploaded, a local build has to beat CI's highest code too
   (§7), and `android:bump` adds only one.

6. **Internal testing track**: Test and release > Testing > Internal testing >
   Create release. Accept **Play App Signing** (the default; Google holds the
   app signing key, your key only signs uploads). Upload the `.aab`. Add
   yourself and any testers by email, and install from the opt-in link on a
   **physical** Android phone. This is the Play analogue of TestFlight
   Internal.

7. **App Links fingerprint**: done 2026-10-07. Both SHA-256s (Play's app signing key `C1:FA:…:19:CC` and the upload key `DF:73:…:21:F1`) are in
   `ANDROID_CERT_SHA256_FINGERPRINTS`. What it took, for the record: Play Console > Test and release > App integrity >
   App signing > *App signing key certificate* > **SHA-256** (not the SHA-1
   beside it). Either paste it into `ANDROID_CERT_SHA256_FINGERPRINTS` in
   `src/lib/android-app-links.ts` (and update the one test that expects it
   empty), or set `ANDROID_CERT_SHA256` in the hosting environment
   (comma-separated). Add the *upload* key's SHA-256 too if you will install
   release builds that did not come from Play. Then check that
   `https://app.houndstack.com/.well-known/assetlinks.json` returns JSON and
   that Play Console's Deep links page shows the domain verified. Until then
   links open the browser, which is the safe failure.

8. **On the phone from step 6, run the device checks** (none of these can be
   proved off a device):
   - Sign in with Google, Apple and email; sign out; sign in again.
   - Grant notifications. Send yourself a push (assign a visit to yourself):
     it arrives, the status-bar icon is the white paw (not a white square),
     and **tapping it opens the right screen**. Settings > Apps > HoundStack >
     Notifications shows a channel named "HoundStack", not "Miscellaneous".
   - Back button: open a sheet (a visit on My Day), press back, the sheet
     closes and the page stays; press back on `/my-day` or `/dashboard`, the
     app goes to the background.
   - Tap an `https://app.houndstack.com/my-day` link in Gmail: the app opens
     on My Day (after step 7). Tap a pay link: the browser opens.
   - Camera on a visit photo, "locate me" on the route map, offline mode
     (airplane mode, complete a stop, reconnect, it syncs).

9. **Store listing** (Grow users > Store presence > Main store listing). The
   positioning is the iOS listing's (2026-10-07): the business system for pet
   service companies that work a route, pet-waste removal first. Routing is
   a feature, not the product.
   - **App name** (30 max): `HoundStack: Pet Business App` (28 characters,
     the same as iOS).
   - **Short description** (80 max): `Schedule, route, invoice and get paid:
     the business app for pet service crews.` (78 characters)
   - **Full description** (4000 max). The iOS text minus what only iOS has:
     no Lock Screen or Dynamic Island line (there is no Android counterpart
     to the Live Activity), and "ON iPad" becomes "ON TABLETS". Do not name
     a website to buy plans on: the same no-steering rule as the in-app copy
     (`BILLING_MANAGED_OUTSIDE_APP`).

     ```
     Schedule the work, run the route, get paid. HoundStack runs the whole business for pet service companies that work a route, starting with pet-waste removal: scheduling and dispatch, the day in the field, invoicing and payments, the client portal and the numbers behind it, in one place. Sign in with your existing account and your business is on your phone.

     FOR THE CREW
     • Today's route, in order, with the drive between stops
     • Start, complete or skip a stop in one tap
     • Photos of finished work, gate conditions and anything that needs saying
     • Gate codes, pet names and yard notes where you need them
     • Clock in and out, and log expenses on the go
     • A notification when your route changes or a stop is added to your day
     • Works with no signal. Everything you do is saved on the phone and syncs itself when you have service again.
     • In English, Spanish, Arabic and Chinese

     FOR THE OFFICE
     • Clients, properties, pets and service history
     • Scheduling, dispatch and automatic route planning across your technicians
     • An alert when a stop is skipped or a truck is running late
     • Quotes, invoices, payments, autopay and account credits
     • Timesheets, expenses and reports
     • The customer portal your clients already use

     ON TABLETS
     Built for the bigger screen, so the office side has room to work.

     REQUIREMENTS
     HoundStack is for businesses with an existing HoundStack account and for the people they invite. The app is free to download.
     ```
   - **App icon** 512x512 PNG: `public/pwa-512.png`.
   - **Feature graphic** 1024x500 PNG or JPEG: required, and not generated
     here. Make one (cream `#fdfaf1`, the hound-in-H, the wordmark).
   - **Screenshots:** `npm run screenshots:play` writes phone (1080x1920),
     7-inch and 10-inch tablet sets to `android/screenshots/`. Upload 2 to 8
     per form factor.
   - **Category:** Business. **Contact email:** support@houndstack.com.
     **Website:** https://houndstack.com.
   - **Privacy policy URL:** `https://app.houndstack.com/legal/privacy` (route
     exists: `src/routes/legal.privacy.tsx`; `https://houndstack.com/privacy`,
     the iOS listing's URL, also works). Check it loads before saving.

10. **App content** (Policy > App content). Answers in §3 and §4: privacy
    policy, ads (**no ads**), app access (the same demo owner account as App
    Review, with a note that it is a B2B app for existing organizations),
    content rating, target audience (**18 and over**), data safety, news
    (no), government (no), financial features (§4), health (no).

11. **Promote to production** once the internal build has passed step 8 and
    the pre-launch report (Play runs it automatically on testing tracks) shows
    no crashes. A staged rollout at 20% is a reasonable first release.

12. **Recurring:** the target API level must be within a year of the latest
    Android release. `targetSdkVersion = 36` in `android/variables.gradle` is
    current today; Play emails before the deadline.

---

## 3. Data safety form answers

Derived from the app and from the privacy policy at `/legal/privacy`, which is
the document these answers must agree with. Play's definitions matter:
"collected" means sent off the device; data used only on the device is not
collected; a service provider processing data for you (Supabase, Stripe,
Twilio, Resend, Google Maps, Geocodio) is not "sharing".

**Overview questions**

- Does your app collect or share any of the required user data types? **Yes.**
- Is all user data encrypted in transit? **Yes** (HTTPS only; cleartext is off
  by default at targetSdk 36 and `allowMixedContent` is false).
- Do you provide a way for users to request that their data is deleted?
  **Yes**: in the app (Profile > Delete my account, `DeleteAccountCard`) and by
  email to support@houndstack.com. Account deletion URL for the form:
  `https://app.houndstack.com/legal/privacy` (section "Data retention and
  deletion"). Play requires this URL because an account can be created from
  inside the app (Google or Apple sign-in with a new email bootstraps one).

**Data types.** All: collected, **not shared**, not processed ephemerally,
purpose **App functionality** unless stated. The one exception is Precise
location, which is declared **shared** (see "On shared" below).

| Play category | data type | required or optional | notes |
|---|---|---|---|
| Location | **Precise location** | Optional | Collected, not ephemeral. Only when a business turns on live tracking: from "on my way" until the visit starts, for at most two hours, app open only. The technician's GPS position and accuracy are sent off the device (`src/lib/live-tracking.functions.ts` upserts lat, lng and accuracy into `visit_live_locations`). Only the latest point is stored, until the visit starts, the technician stops sharing, the business turns live tracking off, or the nightly cleanup. The customer sees it rounded to about 100 m, which still counts as Precise under Play's definition (an area under 3 square kilometers), so do not declare Approximate instead. Used only for the customer's map and late-arrival alerts. The live-tracking part matches `/legal/privacy` (`src/routes/legal.privacy.tsx`); the Tap to Pay purpose is not in the policy yet (see the Tap to Pay note below). Foreground only: no background-location permission is declared. The route map's "locate me" fix stays on the device and is not collected. Also collected for **Fraud prevention, security, and compliance** when a business uses Tap to Pay on Android: the Stripe Terminal SDK reports the device's location to Stripe during Terminal transactions (see the note below). |
| Personal info | Name | Required | Also Account management |
| Personal info | Email address | Required | Also Account management |
| Personal info | Phone number | Optional | SMS sign-in codes and texting consent |
| Personal info | Address | Required | Client and business addresses the business enters |
| Personal info | Other info | Optional | Pets, gate codes and notes the business enters |
| Financial info | Purchase history | Required | Invoices and payments between a business and its clients |
| Financial info | User payment info | Optional | Card entry goes to **Stripe** (service provider); the app keeps brand and last four only |
| Messages | Other in-app messages | Optional | Conversations between a business and its clients in the inbox |
| Photos and videos | Photos | Optional | Visit and DNA-sample photos |
| App info and performance | Crash logs, Diagnostics | Required | Error reports to **Sentry** (service provider, `src/lib/monitoring/`) from the app and the server: the error, the screen's path, device and OS. Tied to the account's user id and org id only; never a name, email, IP, cookies, screen recording or performance tracing. Plus server logs for reliability and security |
| Device or other IDs | Device or other IDs | Optional | The FCM push token, for notifications only |

Do **not** declare: contacts, calendar, SMS or email on the device, web
browsing history, audio, health, files and docs, app interactions or search
history (no analytics SDK), advertising ID (none).

**Approximate location: not listed.** The app asks for the location permission
group and never asks for coarse alone. If a user grants only Approximate, the OS
may deliver a coarse fix, which is still sent as lat/lng, so Precise location
covers it. Do not add a separate Approximate entry. If Play Console asks
whether Approximate is also collected, answer **No**.

**Tap to Pay on Android (Stripe Terminal).** `@capacitor-community/stripe-terminal`
rejects the call unless `ACCESS_FINE_LOCATION` is granted, so Tap to Pay uses
the same permission. Stripe's docs say the SDK needs the device location to
reduce fraud risk and disputes, and that payments are disabled if it cannot be
determined (https://docs.stripe.com/terminal/sdk/android, location permission
section).
Stripe's support page says "We collect GPS data for location verification
during Terminal transactions"
(https://support.stripe.com/questions/tap-to-pay-on-iphone-or-android-and-stripe-terminal).
**Policy gap:** `/legal/privacy` does not yet say that Stripe receives the device location during Tap to Pay. That needs its own policy follow-up and Brendan's OK before the Play form claims it. Proposal, not applied (from Rigel's review of #1170): "If a business uses Tap to Pay on Android, Stripe, our payment processor, also receives the device's location during each payment to verify where it happens and reduce fraud."

So the same **Precise location** entry also covers this: add the purpose
**Fraud prevention, security, and compliance**, alongside App functionality.
Stripe acts as our service provider for payments, the same treatment as card
entry above. The sharing answer for Precise location is covered once, under
"On shared" below: as submitted, it is shared, purpose App functionality.
Stripe's own docs say
the SDK needs only coarse location on Android 12 and later; the plugin version
we ship still requires fine, which is why we declare it.

**On "shared":** when a business turns on live tracking, the client who got
the "on my way" message sees the technician's first name and position rounded
to about 100 m. Play's user-initiated exception covers this (the technician
starts it and can stop it), and the position is processed for us by our hosting
provider as a service provider, so it could be read as "not shared". To be
conservative, Precise location is declared **shared**, purpose App
functionality, as submitted on Dec 4, 2026; it costs nothing in review.

### ACCESS_FINE_LOCATION declaration (submitted Dec 4, 2026)

Play Console now asks apps that request `ACCESS_FINE_LOCATION` why coarse
location or the Android location button is not enough. Play Console shows the
deadline as **Jan 28, 2027** (the help page says Jan 27). With Brendan's OK,
Helm saved this declaration in App content and sent it with the Data safety
change for review on Dec 4, 2026 (#1169). App content no longer lists it under
"Need attention".

**User-facing features ticked:** Live tracking, and Other. Not Navigation: the
app gives no turn-by-turn directions.

**Other, as entered:** "Tap to Pay on Android: businesses take contactless card
payments on the phone through the Stripe Terminal SDK, which requires the
location permission to take a payment."

**Precise location reason, as entered:**

> HoundStack is a field-service app for mobile pet-care businesses. Precise
> location is used only while the app is open and on screen. We do not request
> ACCESS_BACKGROUND_LOCATION and run no location foreground service.
>
> 1. Live tracking ("on my way"). When a business turns live tracking on and a
> technician sends "on my way", the app sends the technician's position every
> 30 seconds while they drive to that customer. The customer sees the
> approaching technician on a map, and the business is told if the technician
> will arrive after the promised window. This needs a continuously updated,
> street-level position for up to two hours. Coarse location (about 3 km²)
> cannot show a vehicle approaching a home or estimate arrival time, and the
> location button grants only a one-time fix, not continuous updates. Sharing
> stops when the visit starts, when the technician taps Stop, when the business
> turns tracking off, or after two hours. We keep only the latest point and
> delete it at those moments and in a nightly cleanup.
>
> 2. Tap to Pay on Android. Businesses take contactless card payments on the
> phone through the Stripe Terminal SDK. The SDK will not take a payment
> without the location permission; Stripe uses the device location to verify
> where the payment happens and reduce fraud and disputes. The business starts
> every payment.
>
> The route map's "locate me" button also reads the position once and keeps it
> on the device. Location is never used for advertising or analytics and is
> never sold. This is described in our privacy policy at
> https://app.houndstack.com/legal/privacy.

**Data safety as submitted the same day:** Precise location collected, not
ephemeral, Optional, purposes App functionality and Fraud prevention, security,
and compliance; shared, purpose App functionality. Everything else unchanged.

**The iOS notes do not agree yet:** `docs/app-store-submission.md` §3 still
calls the live-tracking location "approximate", but the privacy policy and the
Precise answer above say the technician's precise position is sent to us and
only the customer's view is rounded to about 100 m. That file needs its own
follow-up (it also feeds Apple's privacy labels) and is not edited here.

---

## 4. Content rating and the other declarations

**IARC questionnaire.** Category: **All Other App Types** (a business utility;
not a game, not social, not reference or news). Answers:

- Violence, fear, sexuality, nudity, crude humour, language: **No** to all.
- Controlled substances (drugs, alcohol, tobacco): **No.**
- Gambling or simulated gambling: **No.**
- Does the app let users interact or exchange content? **Yes** (a business
  messages its clients through the inbox).
- Does the app share the user's current location with other users? **Yes**
  (live tracking to the client, when the business turns it on).
- Does the app allow purchases of digital goods? **No.**
- Unrestricted web access (an in-app browser to arbitrary sites)? **No.**

Expected result: Everyone / PEGI 3, with the interactive elements "Users
Interact" and "Shares Location".

**Target audience:** 18 and over only. Not designed for children; the Families
policy does not apply.

**Ads:** the app contains no ads.

**Financial features declaration:** HoundStack lets a business invoice its own
clients and take card payment for a physical service through the business's
Stripe account. It is not a bank, lender, wallet, crypto or money-transfer
app. Read the options at submission time: the closest honest answer is "my
app does not provide any of these financial features", with a sentence in App
access saying payments go through Stripe to the business; if the form insists
on a category, pick the payment-processing one rather than leave it
ambiguous. This is the one answer here that is a judgement call.

---

## 5. The billing rule on Android, confirmed

Google Play's Payments policy matches Apple's on the two kinds of money in
this app: a homeowner paying a pet-waste company for a service at their
address is outside Play Billing; a business buying HoundStack software inside
the app would be inside it. HoundStack subscriptions are web-sold, so the
binary must not offer them. Verified 2026-10-03:

- `src/lib/app-store-billing.ts`: `STORE_PLATFORMS = new Set(["ios", "android"])`.
  The runtime gate is on the running platform, and `"android"` is in it.
- The build-time half is the `NATIVE_BUILD` alias in `vite.config.ts` that
  swaps the plan picker for `PlanPicker.native-stub.tsx`. It keys on the build
  (`npm run build:native`), not on a platform, and Android bundles the same
  `dist-native/client` as iOS (`webDir` in `capacitor.config.ts`), so the stub
  is what ships in the `.aab` too. `npm run check:native-bundle` proves the
  stub is present and the real picker absent.
- No Play Billing library and no in-app products. Nothing to configure under
  Monetize.
- The App Links allowlist keeps `/billing`, `/settings/billing` and
  `/settings/addons` in the browser, so a billing email never lands the owner
  on the "managed outside the app" screen.

---

## 6. iOS universal links, noted and not done

The iOS app has no Associated Domains entitlement and the site serves no
`apple-app-site-association`, so links open Safari on iOS. The allowlist in
`src/lib/android-app-links.ts` is the source to generate the AASA
`components` from when that is wanted; it would need the entitlement in Xcode,
the Team ID in the file, and a route like the assetlinks one. Out of scope for
the Android track.

---

## 7. Automated builds: the Android release workflow

`.github/workflows/android-release.yml` does what step 5 of §2 does by hand,
on a GitHub-hosted Ubuntu runner: `npm ci`, `npm run build:native`,
`npx cap sync android` (and fails if the bundle has no `index.html`),
`gradlew bundleRelease` with the upload key, and a `jarsigner -verify` that
fails the run on an unsigned bundle. The output is the signed `.aab` as a run
artifact, `houndstack-<versionName>-<versionCode>.aab` (e.g.
`houndstack-1.0-142.aab`; the file inside carries the same name), kept 14
days. Uploading it to Play from CI is optional and off until the
`PLAY_SERVICE_ACCOUNT_JSON` secret exists (below).
`tests/an-android-release-signed-with-nothing-in-the-repo.test.ts` pins the
parts that are easy to get wrong.

### Running it (the default path: upload by hand)

1. Actions > **Android release** > Run workflow. Leave **versionCode** empty
   unless there is a reason to set it. The **track** input is ignored until
   automatic upload is on.
2. When the run finishes, its summary line gives the versionName,
   versionCode, artifact name and whether the Play upload ran, and a notice
   says the bundle must be uploaded by hand. Download the artifact from the
   run page (GitHub serves it as a `.zip`; the `.aab` is inside).
3. Play Console > Test and release > Testing > **Internal testing** >
   **Create release**, upload the `.aab`, name the release
   `<versionName> (<versionCode>)`, e.g. `1.0 (142)`, and roll it out.

It runs on manual dispatch only. A `push` to `main` trigger is in the file,
commented out, to be switched on once the manual path has uploaded and the
result has been installed from Play on a phone.

### The four required secrets

Settings > Secrets and variables > Actions > New repository secret. The
workflow names any that are empty and stops before building.

| secret | what it is, and where it comes from |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | The **existing** upload keystore from §2 step 3 (`houndstack-upload.jks`, SHA-256 `DF:73:…:21:F1`), base64-encoded: `base64 -i houndstack-upload.jks \| pbcopy` on macOS, then paste. Not a new key: Play accepts uploads from the registered upload key only. |
| `ANDROID_KEYSTORE_PASSWORD` | That keystore's store password, from the password manager. |
| `ANDROID_KEY_ALIAS` | `upload`. |
| `ANDROID_KEY_PASSWORD` | The key's password, from the password manager. |

The keystore is decoded to `$RUNNER_TEMP`, outside the checkout, and deleted
in an `always()` step. The signer's SHA-256 is printed after the check, so it
can be compared with `DF:73:…:21:F1`; a fingerprint is public.

### Optional: automatic upload to Play

There is no Play service account yet, so this is off. Adding the
`PLAY_SERVICE_ACCOUNT_JSON` secret turns it on with no change to the
workflow: the next run uploads the same bundle to the **track** picked at
dispatch (`internal` by default; `alpha`, `beta`, `production`), named
`<versionName> (<versionCode>)` and rolled out to the track's testers
(status `completed`). The artifact is still kept, so a refused upload can be
retried by hand. Without the secret the upload step is skipped and the run
still passes.

To set it up:

1. In a Google Cloud project, enable the **Google Play Android Developer
   API**, create a service account, and create a JSON key for it.
2. In Play Console > **Users and permissions** > Invite new users, invite the
   service account's email and give it access to HoundStack with the release
   permissions (at least "Release apps to testing tracks", plus "Release to
   production…" if it will ever upload to `production`).
3. Paste the whole JSON key as the repository secret
   `PLAY_SERVICE_ACCOUNT_JSON`.

### versionCode

- **The input**, when given. Otherwise **`github.run_number + 100`**, which
  goes up on every run of this workflow.
- Play has accepted **1 and 2** (both built by hand), so the first CI upload
  must be **3 or higher**. The +100 makes that true from run 1, and the
  workflow refuses a code of 2 or lower before building.
- `VERSION_NAME` still comes from `android/version.properties`; change it
  there for a new marketing version.
- A CI build does not need `android/version.properties` bumped and committed.
  The local `npm run android:bundle` still reads `VERSION_CODE` from that
  file, so a local build meant for Play must use a code **above the highest
  one CI has uploaded** (Play Console > App bundle explorer shows it): set
  `ANDROID_VERSION_CODE=<n>` for that one build, or write the number into the
  file. `npm run android:bump` only adds one, which will usually collide.

### What it needs from the environment, which is nothing

`build:native` reads no secret. `scripts/build-native.mjs` sets
`NATIVE_BUILD=1`; the Supabase URL and publishable key are literals in
`src/integrations/supabase/client.ts`; the API origin defaults to
`https://app.houndstack.com`; the Sentry release comes from `GITHUB_SHA` and
the DSN has a public default; the Google Maps browser key, absent at build
time here, is fetched from the server at runtime; and `google-services.json`
is committed, so push is compiled on. That matches Xcode Cloud's
`ios/App/ci_scripts/ci_post_clone.sh`, which sets nothing either.

### Known risk

Like `backup.yml`, it runs on `ubuntu-latest` on purpose (a hosted VM's disk,
with the key on it, is destroyed after the job). If GitHub's hosted runners
are still not allocated to this repository (`docs/self-hosted-runner.md`), the
run fails in seconds with no steps; restore hosted-runner allocation rather
than moving the job onto a self-hosted machine.

# Lock In setup and reference

[Overview](README.md) · [Pairing](#pairing-and-privacy) · [Apple devices](#iphone-iphone-duo-and-ipad) · [Tonal](#tonal) · [Home Assistant](#home-assistant) · [Tests](#development)

## Start the server

From a fresh checkout, use Node 24 or newer. There are no runtime npm dependencies. Keep an existing `.env` if you already have one. Set your time zone and `LOCKIN_PUBLIC_ORIGIN` to the HTTPS address you control before using QR links. For the loopback preview, type the code manually.

```sh
cp .env.example .env
LOCKIN_HOST=127.0.0.1 node --env-file=.env server.js
```

In another terminal, generate the first device code and open [localhost](http://localhost:8787).

```sh
node --env-file=.env src/pairing.js
```

For Docker, edit the same private `.env` and run the following commands instead.

```sh
docker compose up -d --build
docker compose exec lockin node src/pairing.js
```

### Pairing and privacy

- Keep `LOCKIN_PAIRING=1` on shared servers. Use **Setup → Paired devices** on a trusted device. A code grants access to everything in its log. It works once, expires in five minutes and is invalidated after five incorrect attempts. Generating a replacement invalidates the previous code for that log. Device sessions last 180 days and can be revoked individually.
- A pairing code from **Paired devices** shares the existing log. **Invite someone** in web Setup or **Invite someone else** under Paired devices on iPhone lets the owner create a separate log with independent workouts, preferences, drafts, Apple Health summaries and Tonal tokens. The original log keeps the server’s Home Assistant connection. Server administrators can access all the underlying databases. Invite only people who trust the server.
- `node src/pairing.js --qr` prints a pairing code. Set `LOCKIN_PUBLIC_ORIGIN` to your own HTTPS origin to include a QR code. Without it, web and command-line pairing use eight digits only. QR links carry the code in a URL fragment. Confirm pairing only on your own trusted site. Keep codes and QR images private. For Docker, prefix the commands with `docker compose exec lockin`.
- If a secondary log loses its last device, use `node src/pairing.js --list`, then `node src/pairing.js --profile <uuid>` on the server. `node src/pairing.js --reset` revokes **every device and pending invitation** across all logs and generates a new owner code.
- The owner database lives under `data/lockin.db`. Separate logs live under `data/profiles/<uuid>/lockin.db`. Back up all of them together. Original pairings stay with the owner after upgrade.
- Practice uses sample numbers. A local log saves real workouts only in browser storage or a protected, backup-excluded file on the phone. Clearing site data or deleting the app can erase it. Pairing leaves this log separate. Use a paired log from the start for cross-device sync.
- The sample Compose file listens on loopback. Put an HTTPS reverse proxy or Cloudflare Tunnel in front of the app for remote access. Preserve the host and forwarded protocol. Keep the unencrypted origin private. Use a private network between the connector and app. Never expose a server with pairing disabled and no password.
- Store secrets only on the server. Protect the entire data volume and its backups. SQLite contains personal data and unencrypted Tonal session tokens. Back up with SQLite’s online backup API or stop the service before copying the volume.
- Keep one running server per database. Point every client to that server. GitHub stores code and example screens only. In paired mode the browser holds unsent edits in memory until the page is closed. The native app can retry a saved draft on relaunch.

### Continue or correct an entry

- **Training preferences** follow your paired log. If another device saves while your editor is open, **Review latest** loads its choices and replaces your unsaved edits. Change only what you still want to update and save again. The same applies to two tabs sharing a browser log. Update the server and both clients for this check to apply.
- **After midnight** a paired workout or a workout saved in this browser keeps its original date for up to four hours after the latest edit. The draft needs a set, a number or a note. A preview alone expires at midnight. Check the date in Today and the save prompt before logging.
- **History** starts with your latest 40 sessions. Select **Show earlier workouts** to continue. In **Body**, the latest 12 shots appear first. If you just added an older date, it also appears under **Last added** until you reach its place in the list. Use **Show earlier shots** to continue.
- **When a page fails to load**, the list stays available. Try the same button again. Before deleting, check the date and details in the confirmation. You can cancel to keep the entry.

## iPhone, iPhone Duo and iPad

The native SwiftUI app for iOS 17 and later uses the same pairing codes, workout plans and history as the website. On [iPhone Duo](https://developer.apple.com/design/human-interface-guidelines/designing-for-iphone-duo), Today, Training, History, Body, Setup and pairing adapt to the available space. Compact views stack content. On the inner display you can select a workout block in one pane and enter its sets in the other. On iOS 27.1 the system places these panes around an active fold. The app keeps the selected block, entered numbers and clocks outside the resizing panes.

[First workout](docs/ios/first-workout.png) · [Phone preview](docs/ios/today.png) · [Wide preview](docs/ios/wide.png) · [Aero preview](docs/ios/intervals.png) · [Live Activity preview](docs/ios/live-activity.png) · [Widget previews](docs/ios/widget.png)

These previews use sample plans rendered from the SwiftUI components on macOS. System bars and font sizes vary on the device.

- **Today** gives you one goal and explains the recommendation. Adjust duration and Easy day, preview exercises and swap moves before choosing how to train.
- **Training** includes rest and interval timers, per-set checkmarks, weight suggestions and a review before logging. Tap a block to preview its exercises. Choose **Start here on phone** to begin there.
- **History and Body** show completed sessions and the recovery trend. **Setup** manages devices, exercise preferences, Tonal and Home Assistant.
- **Sync** keeps the pairing credential in the device Keychain. Unsent sets have a file-protected local copy excluded from backups. The app removes that copy after the server acknowledges it. A conflicting edit requires a choice before the app discards local changes.
- If you see **Can’t open saved workout**, unlock the device and select **Try again**. The app keeps the unsent file while it waits. **Discard local edits** needs confirmation and permanently removes the unsent copy. Choose **Keep this draft** to cancel.

### Workout Live Activity

If Tonal is connected, choose **Track on phone instead → Start phone timer**. Otherwise tap **Start workout**. Choose **Resume workout** to return to an active draft. Starting phone tracking shows a [Live Activity](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities). Expanding an exercise on Today only previews it. Tapping the Live Activity returns to an active workout. The Lock Screen and Dynamic Island show progress, elapsed time, rest countdowns or the remaining time for an Aero block. The app sends the standard exercise name and omits weights, reps, notes, custom names and recovery data.

Minimizing keeps the timer running. On Today, **Stop timer** ends timing and keeps your draft without logging a workout. In the workout, **End Live Activity** hides the Lock Screen display while timing continues. Logging, replacing the plan or disconnecting the device also stops it. Disable automatic display in **Setup → Live Activities**. The countdowns run locally using system time. Changes from a different device appear when the phone next syncs with the server. The server does not send ActivityKit push notifications.

### Hands-free training

Start the workout on iPhone. Tapping the Live Activity opens the active exercise. Its controls can check the next set, add 15 seconds, skip rest, pause or resume intervals and move on after an exercise. Hold the Dynamic Island to reach the buttons. **Complete set** uses entered numbers first, then the suggested weight if available and the top of the rep range. Uncheck a set on the phone to correct it. **Log session** still requires a review on the phone.

On a folded iPhone Duo the upper pane shows your exercise, target, live pulse when available and a large countdown. The lower pane holds the editor and rest buttons.

| Say to Siri | What happens |
| --- | --- |
| “Log a set in Lock In” | Siri asks for reps and pounds, then confirms the movement. |
| “What did I lift last time in Lock In” | Reads the previous sets for the current movement when available. |
| “Extend my rest in Lock In” | Adds 30 seconds. Change the duration in Shortcuts. |
| “Skip rest in Lock In” | Ends the rest timer and cancels the alarm. |
| “Next exercise in Lock In” | Moves to the next unfinished exercise. |

Logging numbers and reading previous sets require device authentication. If the phone restarted or a saved draft is locked, unlock it and open the session again. These controls edit the Lock In draft. They never operate the trainer or send a workout to Tonal.

### Watch and Apple Health

Open the companion on a paired Apple Watch running watchOS 10 or later. Start the session on the phone. The Watch reaches the phone for every edit. After a disconnection, reopen Lock In on iPhone and tap **Refresh** on the Watch. Check the current set before trying again. Wrist cues run while the Watch app is active. Start **Heart rate** and allow Health access for live pulse and an active monitoring session. The phone drops pulse readings after 20 seconds without an update.

**Save to Health** is a separate choice each workout. Leave it off if Tonal or another app saves your workout. Stopping a live-only session discards the Watch recording. The saved training log on your server is independent.

On iOS 27, enable **Setup → Apple Health → Share workout zones**. Allow reading workouts and heart rate. Lock In checks for five-zone workouts and sends up to 28 calendar days of daily zone minutes to your paired server. It keeps the most complete record when workouts overlap. Raw heart rate samples stay on your devices. A workout without zone data is skipped. Use **Sync zones now** after Health finishes syncing a Watch workout.

Switching off sharing stops uploads from this device. **Remove shared zone data** also deletes the stored totals from the server. Disable sharing on your other devices to prevent re-upload. Neither action deletes anything in Apple Health.

### Plan, alerts and widgets

- **Body → Training load** compares seven days of recorded lifting volume with the previous seven and shows heart rate zones when available. **Today → Why this plan?** explains the current suggestion. The exercise and effort controls remain yours.
- **Today → Weekly review** covers Monday through Sunday. On Sunday it includes the week so far. Later it shows the most recent Sunday’s recap. The website keeps the full review in **History**. Comparable lifts, missed muscle groups and recovery trends come from the shared training log. Compatible devices with Apple Intelligence available can also summarize these facts on device. Generated wording stays local and never sets the training plan.
- **Setup → Training alerts** offers a local Sunday reminder at 6 PM and audible rest alarms on iOS 26 and later. These start off. Rest alarms can sound in Silent mode and Focus, so use **Skip rest** to cancel an active one.
- Add **Lock In** through the Home Screen or Lock Screen widget picker. It shows the last synced plan, weekly progress and available readiness. The widget expires at midnight. iOS chooses background refresh times. Open the app to refresh immediately.

### TestFlight for iPhone and iPad

The [beta page](https://lockin.roflix.club/testflight.html) links to the public invitation and Apple’s TestFlight app. Apple shows current availability when you open the invitation. You can practice and start a device-only log without pairing. A TestFlight invitation only installs the app. To sync a separate log, ask the server owner for an invitation created with **Invite someone**. See [Privacy and feedback](https://lockin.roflix.club/privacy.html).

For external releases, use a new build number and [TestFlightExternal.plist](ios/TestFlightExternal.plist). Pass `LAN_HOST=` and `LAN_CERT_SHA256=` to the archive command so a private configuration in `Local.xcconfig` stays on your network. Check the archived app’s Info.plist for empty `LANHost` and `LANPin` values and confirm `WANHost` points to your public server before exporting. Assign the processed build to the external group and [submit for TestFlight review](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/).

### Internal TestFlight

The beta is **Lock In – Strength & Recovery** in TestFlight. The installed app appears as **Lock In**. Open the invitation on your iPhone with the invited Apple Account, install the build and use the practice or pairing screen. If automatic Watch installation is off, open the Watch app on iPhone and install Lock In from Available Apps.

For the next internal build, increase the project build number, archive the **LockIn** scheme for a generic iOS device, and choose **TestFlight Internal Only** in Xcode Organizer. For command-line uploads, use [TestFlightInternal.plist](ios/TestFlightInternal.plist) with `xcodebuild -exportArchive` and automatic signing. Use `PATH=/usr/bin:/bin:/usr/sbin:/sbin` for that command so both ends of Xcode’s archive copy use Apple’s rsync. Internal builds cannot be promoted to public distribution. Manage internal access separately in [App Store Connect](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/).

### Install

With Xcode 27.1 or newer signed in and a team configured, run [the Mac installer](scripts/install-ios.command). Connect and trust the phone, enable Developer Mode, then select it in Terminal. Xcode may register the selected device with your team. The installer signs and installs the app directly on that device. You can also open [the Xcode project](ios/LockIn.xcodeproj), select the **LockIn** scheme and run it on your device.

Enable automatic signing for all three targets. The app and widget share the group `group.club.roflix.lockin`. The iPhone and Watch apps use HealthKit. For your own deployment, change the shared group in both entitlements and in `WidgetSnapshot.swift` alongside your bundle IDs.

The native app targets the hosted instance by default. Its remote host lives in [ios/Config.xcconfig](ios/Config.xcconfig). When self-hosting elsewhere, set `WAN_HOST` to the hostname and optional port of your server’s `LOCKIN_PUBLIC_ORIGIN`, then rebuild. For example, `gym.example.org:8843` pairs with `https://gym.example.org:8843`. The app creates and recognizes QR invites for that configured address. Scanning only fills the code. Tap **Pair device** to connect. For local priority, add a private, ignored `ios/Local.xcconfig` with these settings and rebuild.

```ini
DEVELOPMENT_TEAM = YOUR_TEAM_ID
LAN_HOST = gym.local
LAN_PORT = 8879
LAN_CERT_SHA256 = lowercase_sha256_of_the_DER_leaf_certificate
```

Set `LOCKIN_TLS_PORT`, `LOCKIN_TLS_KEY` and `LOCKIN_TLS_CERT` on the server and mount the certificate directory read-only. Use `openssl x509 -in lan.crt -outform der | shasum -a 256` to obtain the pin. The app prefers the pinned LAN server, tries remote HTTPS when needed and rechecks the local route after 45 seconds or when you return to the app. Writes check the route before sending. The client never blindly resends a completed session or a Tonal export after a network interruption. Refresh the pin whenever you replace the LAN certificate. Browsers use the address you open.

## Integrations

### Home Assistant

Set `HA_URL`, `HA_TOKEN`, the local time zone and the sensor IDs in [the environment template](.env.example). The normal installation reads the HA REST API directly.

The [Unraid sensor bridge](bridge/README.md) is an alternative for installations with the Home Assistant SSH app. It refreshes selected readings every ten minutes, even when all client devices are asleep. The Supervisor token stays on Home Assistant. The Body screen shows the collection time. The app warns after 30 minutes and ignores snapshots aged 24 hours or more.

Current Oura data takes priority. Withings Sleep contributes only when all three current Oura readings are missing. Lock In keeps the latest valid reading per Oura data date and compares today with **up to 28 prior nights**. Each metric needs seven prior readings and at least one in the last three nights. Missing nights stay blank.

Set `HA_ENTITY_HRV` to the nightly average Oura HRV sensor in milliseconds. Training load also accounts for repeated muscle groups, changes in lifting volume and shared Apple Health zone minutes.

The default fatigue flag uses scores below 70, sleep under six hours, a drop of ten points from your median or an hour less sleep than usual. A stronger night can restore the suggested duration to 45 minutes while keeping an easy lift. See [the full rules](WORKOUT_LOGIC.md). These are adjustable planning suggestions. [Oura’s readiness guidance](https://support.ouraring.com/hc/articles/360025589793) explains its own score.

### Tonal

While paired, open **Setup → Connect Tonal** over HTTPS. Use a server you trust. It verifies your app sign-in and movement library, discards the submitted password, saves session tokens in the log and starts importing completed workouts. Progress appears during import. The training recap includes recent consistency, a heaviest recorded set when available and a next session suggestion. A log linked to one Tonal profile rejects a different account.

For the original owner, an alternative is to run `docker compose exec -i lockin node src/connect-tonal.js` through a private launcher that supplies your Tonal email and password on **two lines of standard input**. The included [Mac sign-in script](scripts/connect-tonal.command) prompts without echoing the password. It checks the profile and catalog, then saves session tokens. For a server install you can also supply `TONAL_REFRESH_TOKEN` in the server environment.

After a command-line sign-in the scheduler starts the first import within a minute when enabled. Lock In reads your completed Tonal workout history in batches, skips external activities and saves working sets with recorded reps. It checks every three hours by default and uses Tonal’s workout IDs to avoid duplicates. With automatic sync enabled and the last sync successful, it checks every ten minutes from halfway through the planned duration until an hour after the expected finish. If the workout summary endpoint is unavailable (404 or 405), the older activity feed covers only the 20 most recent activities.

Set `TONAL_SYNC_HOURS=0` to disable automatic imports or use **Setup → Sync Tonal now** for an immediate check.

**Today → Review for Tonal → Save to Tonal** creates a template. Open **Custom** on the trainer and select the exact title shown on Today. You can close the app. Saving never starts the trainer, a phone timer or a Live Activity.

If saving is unconfirmed, check **Custom** on Tonal before trying again. Another device can save a workout while your review is open. Check the exact title on Today, even if the plans use the same duration.

Paired devices share the saved title, the result and dismissal. **Check for results** runs an immediate sync. The result appears when a single new activity matches the title, timing and movements. Other imports stay in History. The card stays on Today until you dismiss it or the day changes, with a four-hour window for late sessions. **Back to planning** hides the card across devices and keeps the template and history.

A matching Tonal workout can fill in a manual completion with no set numbers. The date, generated title, planned duration and exercises have to agree. Ambiguous matches and entries with manually logged numbers stay separate. Your active workout keeps its exercises when a background sync changes the history.

The community [Tonal API](https://github.com/danmarai/tonal-api/blob/main/docs/api-reference.md) is unofficial. It can change and personal movement support depends on what the API returns. Manual logging works independently.

Create variations in the [Tonal mobile app](https://tonal.com/blogs/all/introducing-custom-moves-on-tonal) under **Custom → Moves**. Lock In reads available variations. The workout review uses existing IDs and unambiguous catalog names. If an exercise is unavailable, add it in Tonal or swap it in Today. No partial workouts are sent.

## Development

Regenerate the starter catalog with `node scripts/starters.mjs` when changing the training rules. The web app and iOS bundle use the same [30 starter plans](public/Starters.json). Run the server tests and optional UI tests from the project root.

```sh
npm test
python3 -m unittest discover -s bridge -p 'test*.py'
```

The browser workflow test uses a temporary jsdom installation and a disposable database.

```sh
deps=$(mktemp -d)
npm install --ignore-scripts --prefix "$deps" --no-package-lock --no-save jsdom@26.1.0
NODE_PATH="$deps/node_modules" node scripts/test-web.mjs
NODE_PATH="$deps/node_modules" node scripts/test-web.mjs --tonal
```

The browser tests also check review, saving to a simulated trainer, tracking manually and receiving a result.

On a Mac with Xcode, run `node --test ios/Tests/models.test.js` to check QR validation, phone-only storage, starter plans, the Swift workout models, protected draft recovery, intermittent connections and multiple devices. Use `node scripts/ios-anatomy.mjs` to rebuild the SwiftUI muscle layers after changing the anatomy paths.

The suite starts disposable servers and databases. It covers training, progression, sync conflicts, device revocation, historical baselines, Tonal authentication and workout export using test fixtures. No live accounts are required.

| Area | Source |
| --- | --- |
| Training and progression | [src/program.js](src/program.js) |
| Recovery and sensor history | [src/recovery.js](src/recovery.js), [src/oura.js](src/oura.js) |
| Weekly coach and zone summaries | [src/coach.js](src/coach.js), [src/health.js](src/health.js) |
| Watch, widgets and Live Activity | [Watch](ios/LockInWatch), [WidgetKit extension](ios/LockInLive) |
| Shared drafts and pairing | [src/live.js](src/live.js), [src/pairing.js](src/pairing.js) |
| Interface | [public](public), [iOS app](ios/LockIn/LockInApp.swift) |

Geist is bundled under the [OFL](public/geist-LICENSE.txt). The QR generator uses [qrcode-generator](src/vendor/LICENSE-qrcode.txt) under MIT. The anatomy paths in the app and README adapt react-native-body-highlighter under its [MIT license](public/anatomy-LICENSE.txt).

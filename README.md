[![Lock In — Your next set starts with your last one. A 20-minute workout for legs and chest.](docs/lock-in.svg)](https://lockin.roflix.club/)

**Lock In turns your recent lifts, last night’s sleep and the time you have into a strength workout.** Pick 20, 45 or 60 minutes. Connect Tonal and Oura for a plan that explains which muscles to train, what weight to try and why.

**[Try it on the web →](https://lockin.roflix.club/)** · [TestFlight beta](https://lockin.roflix.club/testflight.html) · [Self-host](#run-your-own-server)

## Try two sets

Choose **Try a sample workout → 20 min → Try a sample set**. Log the deadlift, then the incline press. The 90-second rest timer starts after the second set. Tap either set to edit the reps while you rest.

Practice stays out of History. You don’t need equipment, an account or a pairing code.

## What should I lift today?

One rep can change your next workout. Here’s how a paired log uses your last incline press to set a target for the next one.

| Reps at 40&nbsp;lb | Next target |
| --- | --- |
| 12,&nbsp;12,&nbsp;11 | **40 lb** · Aim for one more rep. |
| 12,&nbsp;12,&nbsp;12 | **42 lb** · All three sets hit 12. |

An easy day leaves your working weight alone. [See the test behind this example](test/starters.test.js) or [read the training rules](WORKOUT_LOGIC.md).

- **Short on time?** The 20-minute plan pairs two main lifts when possible and adds core work. Choose **Bodyweight only** to train without a machine.
- **Rough night?** Lock In can suggest a shorter or easier session based on up to 28 nights of Oura history. Withings Sleep fills in when Oura readiness, sleep score and sleep duration are all missing.
- **Heavy week?** Compare lifting volume across the last two weeks in **Body → Training load**. You can [share daily zone minutes from Apple Health](SETUP.md#watch-and-apple-health) while keeping raw heart rate samples on your devices.

**Today** explains the suggestion. Change the duration, choose **Easy day** or swap exercises before you start.

## Train on Tonal without logging twice

[![Oura, Withings, Apple Health and training history inform the plan. You approve a template for Tonal. Completed sets sync back to Lock In.](public/how-it-works.png)](https://lockin.roflix.club/how-it-works.html)

1. **Connect Tonal.** Open **Setup** in a paired log to import completed Tonal classes and custom workouts.
2. **Review for Tonal.** Check the exercises on Today. Swap a missing move or add it under **Custom → Moves** in the Tonal mobile app and review again.
3. **Save to Tonal.** Find the title from Today under **Custom** on your trainer. Set the resistance and start there. Saving the template never starts the trainer, phone timer or Live Activity.
4. **Check for results** after training, or let the server sync automatically. Your completed sets inform the next plan.

If the save confirmation never arrives, check **Custom** before sending again. [See what gets shared](https://lockin.roflix.club/how-it-works.html) · [Tonal setup and limitations](SETUP.md#tonal)

## Take your workout with you

<p align="center">
  <img src="docs/screens/workout.png" width="30%" alt="Workout with weights and reps for each set">
  <img src="docs/screens/body.png" width="30%" alt="Recovery view with Oura trends">
  <img src="docs/screens/review.png" width="30%" alt="Workout review before sending to Tonal">
</p>

<p align="center"><sub>Design previews with sample data · <a href="docs/screens/">Screen gallery</a> · <a href="docs/ios/wide.png">Wide layout</a> · <a href="docs/ios/live-activity.png">Live Activity</a></sub></p>

- **Track away from Tonal.** Choose **Track on phone instead → Start phone timer** to follow a paired workout on your [Lock Screen](SETUP.md#workout-live-activity) or [Apple Watch](SETUP.md#watch-and-apple-health). On the web, choose **Track here instead → Start timer**. **Stop timer** keeps your draft.
- **Switch screens.** Wait for **Draft synced** on the web or **Synced** on iPhone. If the connection drops, keep the tab open and choose **Unsaved · Retry** after reconnecting. The iPhone app keeps unsent sets even if you close it.
- **Catch a missed set.** Entered reps but forgot the checkmark? Lock In flags those numbers before you finish the workout or swap that exercise. [Correct an entry](SETUP.md#continue-or-correct-an-entry)

## Where should your log live?

**Start fresh** saves workouts in this browser or on this device. Clearing site data or deleting the app can erase them. Pairing later leaves that history separate.

**Use my existing log** syncs plans, drafts and history across devices. On a paired device, choose **Setup → Paired devices → Get pairing code**. Scan the QR code or enter the eight digits on the new device. The code works once for five minutes and opens your log.

**Inviting a friend?** Create a separate log with **Invite someone** on the web or **Invite someone else** on iPhone. [Pairing and privacy](SETUP.md#pairing-and-privacy)

**On iPhone or iPad?** [Check TestFlight availability](https://testflight.apple.com/join/2epU153k). Installing the app gives you access to practice and a local log. If enrollment is closed, [try both on the web](https://lockin.roflix.club/).

## Run your own server

Use Git and Node.js 24 or newer. A fresh checkout needs no npm install.

```sh
git clone https://github.com/rohanpandula/lock-in.git
cd lock-in
cp .env.example .env
LOCKIN_HOST=127.0.0.1 node --env-file=.env server.js
```

Open [localhost:8787](http://localhost:8787/) to practice. To pair the first browser with this server, run the following in a second terminal from the same checkout.

```sh
node --env-file=.env src/pairing.js
```

Choose **Use my existing log** on localhost and enter the eight digits. Set your time zone in `.env` and [configure HTTPS](SETUP.md#start-the-server) for remote access.

**Self-hosting with iOS?** The TestFlight app connects to the hosted server. For your own server, [set `WAN_HOST` and rebuild the app](SETUP.md#install). You can also configure a preferred LAN connection with HTTPS fallback.

[Docker & Unraid](SETUP.md#start-the-server) · [Home Assistant](SETUP.md#home-assistant) · [iOS builds](SETUP.md#iphone-iphone-duo-and-ipad) · [Read-only API](API.md) · [Tests](SETUP.md#development) · [Design](DESIGN.md)

Lock In is an independent project unaffiliated with Tonal. The Tonal integration uses an unofficial API and depends on the movements it returns. Oura and Withings are optional through Home Assistant. Recovery suggestions are training estimates.

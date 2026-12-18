[![Lock In — Your next set starts with your last one. A 20-minute workout for legs and chest.](docs/lock-in.svg)](https://lockin.roflix.club/)

**Lock In builds your next strength workout from your last few sessions, last night’s sleep and the time you have today.** It brings your Tonal history and Oura trends into the same decision. Open the app and you’ll see which muscles to train, what weight to try and why.

**[Try two sample sets →](https://lockin.roflix.club/)** &nbsp; · &nbsp; **[TestFlight beta](https://lockin.roflix.club/testflight.html)** &nbsp; · &nbsp; [Training rules](WORKOUT_LOGIC.md) &nbsp; · &nbsp; [Run your own server](SETUP.md) &nbsp; · &nbsp; [iPhone & Watch](SETUP.md#iphone-iphone-duo-and-ipad)

- **Short on time?** Switch from 60 to 20 minutes. Lock In picks two main lifts from different muscle families when available, pairs them and adds core work.
- **Rough night?** Compare today’s Oura readings with up to 28 nights of your own history. Recent lifting volume also counts. See the reason for an easier session and change it if you want.
- **Already lifting on Tonal?** Import completed workouts, including ones you built elsewhere. Review a new session against your movement library and Custom Moves before sending it back.
- **Mid-set?** Check off the deadlift and the app cues the press. Finish the pair and the rest timer starts. Follow along on your Lock Screen or Apple Watch.

## How Lock In works with Tonal

Say you pressed 40 lb for **12, 12, 11** last time. When that lift comes up again, Today can give you one goal for the session. Get that last rep at 40 lb.

1. **Review for Tonal** shows the workout in order and flags any missing or ambiguous movements. Change the time or choose Easy day before saving.
2. **Save to Tonal** puts the workout under **Custom**. Your paired phone and browser both show the exact name to open on the trainer. Leave your phone in your bag. Tonal records the sets.
3. **Check for results** after training, or let the server sync. When all three sets reach 12, the next target for that press is **42 lb**. Easy sessions leave your working weights alone.

Training away from Tonal? Choose **Track on phone instead** or **Track here instead**. Reviewing or saving a template never starts a Live Activity.

[![Oura, Withings, Apple Health and your training history shape a plan. After you approve a workout, Tonal receives the template. Completed sets return to your log on sync.](public/how-it-works.png)](https://lockin.roflix.club/how-it-works.html)

[See what gets shared with Tonal →](https://lockin.roflix.club/how-it-works.html)

## What changes next time?

Take the incline chest press. Your target is **8–12 reps** across three working sets. Here’s how the same 40 lb lift can lead to two different plans.

| Last workout | Next suggestion | Why |
| --- | --- | --- |
| 40 lb × 12, 12, 11 | **40 lb** | Build the last set to 12. |
| 40 lb × 12, 12, 12 | **42 lb** | All three sets reached the top of the range. |

An easy day leaves your working-weight progression alone. Take more than four weeks away from the lift and the first suggestion drops 5%. [See the test for this example](test/starters.test.js) or [read the calculation](src/program.js).

<p align="center">
  <img src="docs/screens/workout.png" width="30%" alt="Workout view with weights and reps for each set">
  <img src="docs/screens/body.png" width="30%" alt="Recovery view with Oura trends">
  <img src="docs/screens/review.png" width="30%" alt="Full workout review before sending to Tonal">
</p>

<p align="center"><sub>Design previews with sample data · <a href="docs/index.html">Screen gallery</a> · <a href="docs/ios/wide.png">Wide layout</a> · <a href="docs/ios/live-activity.png">Live Activity</a></sub></p>

## Try a workout before you connect anything

1. Open [Lock In on the web](https://lockin.roflix.club/) or the [iPhone beta](https://lockin.roflix.club/testflight.html). On a new device, choose **Try a sample workout → 20 min → Try a sample set**. [Preview the first screen](docs/ios/first-workout.png).
2. Change a rep count, log both moves and edit either set during the rest timer. Practice leaves your history untouched.
3. Choose **Start fresh** from the welcome screen to keep real workouts on this device. Set a goal, experience level, usual duration and equipment. You can train with a bench, without one or with bodyweight alone.

| | Local log | Paired log |
| --- | --- | --- |
| Where it lives | This browser or iPhone | Your own server |
| What you get | Starter plans, guided sets, rest timers and history | Shared drafts, progression, weekly reviews and optional integrations |
| How to start | Choose a local log | Scan a QR code or enter eight digits |
| Switching devices | Stays on the original device | Wait for **Synced**, then pick up on another screen |

**Want your existing history?** Choose **Use my existing log**. Scan your pairing QR code or enter eight digits from **Setup → Paired devices → Get pairing code** on a device you already use. TestFlight handles installation. Your code opens your log. Choosing a local log creates a separate history that stays local even after pairing. To give someone else a fresh start, the owner can choose **Invite someone** in web Setup or **Invite someone else** under Paired devices on iPhone.

## Run it locally

With Git and Node.js 24 or newer, start a private preview from a fresh checkout. No npm install is needed.

```sh
git clone https://github.com/rohanpandula/lock-in.git
cd lock-in
cp .env.example .env
LOCKIN_HOST=127.0.0.1 node --env-file=.env server.js
```

Open [localhost:8787](http://localhost:8787/) for practice. To pair with this local server, run `node --env-file=.env src/pairing.js` in another terminal from the checkout and enter the eight digits on localhost. Use the QR code only after configuring your own HTTPS address.

Lock In is an independent project with no affiliation with Tonal. It uses an unofficial API and depends on the movements Tonal returns. Oura and Withings are optional through Home Assistant. Recovery suggestions are training estimates.

**[View the TestFlight invite ↗](https://testflight.apple.com/join/2epU153k)** for iPhone and iPad. Public testing starts after Apple approves a build. If the beta is closed, [practice on the web](https://lockin.roflix.club/) and keep a local log without pairing.

[Setup & privacy](SETUP.md#pairing-and-privacy) · [Docker & Unraid](SETUP.md#start-the-server) · [Integrations](SETUP.md#integrations) · [Read-only API](API.md) · [Development & tests](SETUP.md#development) · [Design](DESIGN.md)

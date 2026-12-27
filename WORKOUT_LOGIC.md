# How Lock In plans training

[Overview](README.md) · [Lifting plan](#5-choosing-which-muscles-to-train-today) · [Recovery](#9-effort-level-for-the-day) · [Working weights](#10-progression-weight-selection)

The paired planner uses training history, preferences and available recovery data. [The training engine](src/program.js) selects exercises and working weights. [The server](server.js) applies each log’s settings. The same inputs give the same plan.

## 1. Who it is for

The original preset favors muscle growth, supported lifts and a variable schedule. The goal is to make a short week useful and rotate work across muscle groups when sessions are far apart.

Choose **20, 45 or 60 minutes**. The **new to lifting** and **build a habit** options default to easy effort. A conditioning goal prioritizes Aero when the week has at least as many lifts as conditioning sessions. A gym without a bench uses standing chest presses and filters bench exercises from the choices. The bodyweight option uses a separate reps-only circuit without Tonal export. Local logs use [starter plans](src/starters.js) and previous entries on that device.

## 2. Equipment

- **Tonal 2**: a wall-mounted cable machine with two arms and digital resistance up to about 250 lb combined. Attachments: handles, bar, rope, ankle straps / Pilates loops.
- **Adjustable bench** (flat through upright). Heavy, so moving it is a cost.
- No free weights, no leg press, no machines.

Tonal resistance modes the app can switch on per exercise:

| Mode | What it does |
|---|---|
| Spotter | Reduces the load mid-rep if the bar speed stalls |
| Eccentric | Adds load on the lowering phase |
| Chains | Load increases through the range, heaviest at lockout |
| Burnout | On the last set, load drops as you fatigue so you keep going |
| Drop set | On the last set, load steps down when velocity falls |

Tonal's "Aero" mode (rowing-like cable intervals at resistance levels 1 to 10) is used for cardio.

## 3. The exercise pool

Main lifts are grouped into six movement patterns, each belonging to a family. A session's main lifts are always drawn from these.

| Pattern | Family | Variants (in default order) |
|---|---|---|
| Hamstrings and glutes | legs | Neutral Grip Deadlift, Barbell Glute Bridge, Barbell RDL |
| Quads | legs | Barbell Front Squat, Barbell Back Squat, Goblet Squat, Bulgarian Split Squat |
| Chest | push | Incline Chest Press, Bench Press |
| Lats | pull | Neutral Lat Pulldown, Straight Arm Pulldown |
| Upper back | pull | Chest Supported Row, Barbell Bent Over Row |
| Shoulders | push | Seated Overhead Press, Standing Overhead Press |

Isolation ("accessory") groups:

| Group | Family | Variants |
|---|---|---|
| Biceps | pull | Incline Biceps Curl, Hammer Curl |
| Triceps | push | Triceps Extension, Triceps Kickback |
| Side and front delts | push | Seated Lateral Raise, Lateral Raise, Front Raise |
| Rear delts | pull | Chest Supported Reverse Fly, Face Pull, Reverse Fly |
| Chest isolation | push | Incline Chest Fly, Bench Chest Fly |

Every session ends with **Reverse Crunch on the Pilates straps** (the only direct ab work).

The cable plan skips leg curls and leg extensions to avoid changing ankle straps. There is also no direct calf work, no adductor/abductor work, and no forearm or trap isolation. Legs are trained with compounds only.

### Rep range, Tonal mode and bench setting per exercise

| Exercise | Reps | Mode | Bench | Step up |
|---|---|---|---|---|
| Incline Chest Press | 8-12 | Spotter | Incline 45° | upper |
| Bench Press | 6-10 | Spotter | Flat | upper |
| Seated Overhead Press | 6-10 | Spotter | Upright | upper |
| Standing Overhead Press | 8-12 | Spotter | none | upper |
| Neutral Lat Pulldown | 8-12 | Spotter | none | upper |
| Straight Arm Pulldown | 10-12 | Eccentric | none | small |
| Chest Supported Row | 8-12 | Spotter | Incline 45°, chest down | upper |
| Barbell Bent Over Row | 8-12 | Spotter | none | upper |
| Barbell Front Squat | 6-10 | Spotter | none | lower |
| Barbell Back Squat | 6-10 | Spotter | none | lower |
| Goblet Squat | 8-12 | Eccentric | none | upper |
| Bulgarian Split Squat | 8-12 per side | Spotter | Flat, rear foot up | upper |
| Neutral Grip Deadlift | 6-10 | Spotter | none | lower |
| Barbell Glute Bridge | 8-12 | Chains | Flat, shoulders on bench | lower |
| Barbell RDL | 8-12 | Spotter | none | lower |
| Incline Biceps Curl | 8-12 | Eccentric | Incline 45° | small |
| Hammer Curl | 10-12 | Drop set | none | small |
| Triceps Extension | 10-12 | Burnout | none | small |
| Triceps Kickback | 10-12 | Drop set | none | small |
| Seated Lateral Raise | 12-15 | Drop set | Upright | small |
| Lateral Raise | 12-15 | Drop set | none | small |
| Front Raise | 12-15 | none | none | small |
| Chest Supported Reverse Fly | 12-15 | Eccentric | Incline 45°, chest down | small |
| Face Pull | 12-15 | none | none | small |
| Reverse Fly | 12-15 | Eccentric | none | small |
| Incline Chest Fly | 10-12 | Eccentric | Incline 45° | small |
| Bench Chest Fly | 10-12 | Eccentric | Flat | small |
| Reverse Crunch (straps) | 12-15 | none | none | small |

Mode policy: **Spotter on main lifts** so sets can be taken close to failure safely. **Chains only on the glute bridge**, where the hard part is the lockout; everywhere else Chains would lighten the stretched position. **Eccentric, Burnout and Drop set only on isolation work** (plus Eccentric on the goblet squat, where the arms limit the load).

Each exercise has exactly one mode, always the same one. Burnout and Drop set apply to the last set only. Only three bench settings exist on purpose (Flat, Incline 45°, Upright) so the bench moves less; press, row, curl and fly all share the single 45° incline.

## 4. Session shapes by available time

| | 20 min | 45 min | 60 min |
|---|---|---|---|
| Main lifts | 2, paired when the setup allows | 4 | 4 |
| Sets per main lift | 3 | 3 | 4 on two of them, 3 on the other two |
| Accessory exercises | 0 | 2 | 4 |
| Sets per accessory | n/a | 2 | 2 |
| Rest, main lifts | 1:30 after each superset pair | 2:00 | 2:00 |
| Accessory rest | n/a | Usually 45 seconds after each pair or single set | Same |
| Cardio finisher | none | none | none |
| Reverse crunch | 2 sets | 3 sets | 3 sets |
| Total hard sets (excl. abs) | 6 | 16 | 22 |

The table shows a full working session with all movement patterns available. At 60 minutes, the most overdue leg lift and the most overdue upper-body lift each get a fourth set. If every main lift is resting, the planner uses the remaining accessories and core work.

**Warm-up** applies to the first main lift. The 20-minute plan uses 60% × 6. Longer plans use 50% × 8 and then 75% × 3.

**Supersets** keep one bench setting for both exercises. The 20-minute plan aims to cover two families. A swap that makes the two setups incompatible separates the lifts into individual blocks. The same bench rule applies to accessory pairs.

**Time estimates** include warm-up, working sets and recovery between sets. The last lift goes straight to review. Bodyweight circuits allow 54 seconds per exercise and one minute of rest between rounds. They end after the final rep. Aero rounds include their scheduled recovery. If a replacement takes a plan over budget, the planner can shorten accessory rests to 30 seconds and explains this in the plan.

## 5. Choosing which muscles to train today

1. For each of the six patterns, compute **days since it was last trained** from the log. A pattern counts as trained on a date if any of its variants was logged that day. Bodyweight exercises count toward the corresponding patterns even when you switch back to weights. They never set a weight target. Other Tonal workouts (coach-led classes) count too, mapped by Tonal's muscle labels. Never trained counts as 14 days; staleness is capped at 14.
2. A pattern trained **today or yesterday** is "resting". Resting patterns go to the back of the line.
3. Sort patterns: rested before resting, then most days since trained, then a fixed tie-break order (hamstrings, quads, chest, lats, upper back, shoulders).
4. Pick main-lift patterns:
   - **20 min (2 patterns):** the top pattern, plus the top pattern from a different family.
   - **45 / 60 min (4 patterns):** first one rested pattern from each family (legs, push, pull), then the next most overdue pattern of any family.

Consequences:
- Training once a week, everything is stale, so every 45/60-minute session is full body, and week 2 picks the patterns week 1 skipped.
- Training on consecutive days, yesterday's patterns rest, so it splits itself. Three 20-minute days in a row cover all six patterns.
- Accessory groups do not affect the pattern clocks. They are chosen by which group was done least recently, with one guard (section 7).

## 6. Choosing the exercise variant within a pattern

Each exercise starts as go-to, normal or skip. You can edit these defaults in Setup.

- **Go-to:** Incline Chest Press, Chest Supported Row, Seated Overhead Press, Incline Chest Fly, Incline Biceps Curl, Chest Supported Reverse Fly. (All bench-supported.)
- **Skip:** Barbell RDL, Bulgarian Split Squat. (Both balance-limited.)

Selection rules, in order:

1. An exercise resting an injury is excluded.
2. A "skip" exercise is excluded unless it is the only thing left in its group. **A pattern can never be dropped by preference**, so quads and hamstrings are always trained with something.
3. If the group has a go-to: use it, **except** that a non-go-to variant is used instead when it has never been done, or has not been done for 21+ days, and the go-to was done more recently than it. So alternates come around roughly every three weeks.
4. If the group has no go-to: use the variant done least recently (simple rotation).
5. If every variant of a pattern is injured, the pattern sits out and another takes its slot.

With the defaults, hamstrings alternate Neutral Grip Deadlift and Barbell Glute Bridge; quads rotate Front Squat, Back Squat and Goblet Squat; chest is mostly Incline Press with Bench Press about every third week.

### Bench constraints on selection

- Main lifts in one session may use **at most two bench settings** (one, in a 20-minute superset). If the preferred variants need more, the setting used by the fewest lifts is traded away by switching those lifts to a variant that needs no bench or a setting being kept.
- For each accessory, the preferred variant is used unless it needs a different bench setting from the one the bench is in after the main lifts, and another allowed variant does not. (A flat-bench day gets the flat fly; an incline day gets the incline fly.)

## 7. Choosing accessories

- 45 min: the 2 accessory groups done least recently. 60 min: the 4 least recent.
- **Overlap guard:** if a family's main lifts (push, pull or legs) were trained today or yesterday and are not part of today's session, that family's isolation groups go to the back of the queue. Example: heavy pressing yesterday means triceps, delts and chest isolation are held back today.
- Variant within the group by the rules in section 6.

## 8. Exercise order inside a session

1. **Leg lifts first, always:** the squat pattern, then the hip pattern (deadlift / glute bridge). This overrides bench efficiency.
2. Upper-body main lifts that need no bench.
3. Upper-body main lifts on the bench, one setting at a time.
4. **Isolation work after the main lifts**, paired where possible, starting with the current bench setting.
5. Reverse crunches.

Simulated over five weeks of 60-minute sessions this averages under two bench setups per session, never more than three.

## 9. Effort level for the day

A "fatigue signal" is any one of:

- 4 or more sessions in the previous 7 days
- reps below the bottom of the range on at least two lifts in the latest lifting session of the previous seven days, if it was a working day. Completing an easy lift clears this short-term flag. Cardio does not replace a lifting session.
- Current Oura readiness or sleep score below 70, or Oura sleep duration under six hours
- A drop from the personal Oura median of at least 10 points in either score or at least one hour in sleep duration
- Only when all three Oura metrics are unavailable, a Withings sleep score below 70 or total sleep under six hours

Use the latest valid reading per Oura data date in the preceding 28 calendar days. Each median needs seven nights and a reading within the last three nights. Today never contributes to its own median.

A sleep flag normally suggests 20 minutes. When the only flag is readiness of 60–69, a stronger night can restore your preferred duration at easy effort. Readiness needs to be at least five points above your median, sleep score at least 70 and sleep duration at least seven hours and at least your median. Today and Body use the same suggested duration. The default without a saved preference is 45 minutes on days without a time reduction. You can change the duration or effort. Without a duration override, the read-only plan and recovery endpoints use the same saved time and shared signals. They exclude private Apple Health zone totals.

### Training load and weekly review

The following planning rules apply to recorded sets and available daily zone totals. They are heuristics for a training suggestion. They have no diagnostic meaning.

- Compare the last seven days of weight × reps with the previous seven. Aero interval counts and resistance levels stay in the original log and do not add pounds to lifting volume. A rise of at least 30% counts as one signal when each period has at least two days with measured sets.
- Count at least 25 minutes in heart rate zones 4 and 5 across today and yesterday as one signal. Missing zone data contributes nothing.
- Count at least three weighted sets for the same muscle group on each of two consecutive days within the last three days as one signal.
- Two signals suggest a shorter session. One can also qualify when Oura HRV on both last night and the night before falls at least 20% below its usable median. A single HRV reading never changes the plan.

The default budget on a flagged day is 20 minutes. Easy Aero reduces the resistance ranges by two levels, with a minimum of one, and drops one core set per exercise. The interval clock stays the same. Manual effort and duration choices take precedence.

The weekly review compares the Monday–Sunday period ending on the latest Sunday to the week before. Strength comparisons require the same exercise, variation, mode and reps on regular or push days. The review reports the three largest increases when available. If the weeks share no comparable sets, it explains why a comparison is unavailable. Weekly Oura changes require at least three recorded nights for that metric in both weeks. A steady average reads “unchanged.” Measured time and the planned duration of untimed sessions appear separately. Each server calculation uses the server time zone. The iPhone can add local wording without changing these rules.

### Lifting effort

| | No fatigue signal | Fatigue signal |
|---|---|---|
| 20 min | Working day | Easy day |
| 45 min | Working day (Push day if Oura readiness is 85+) | Easy day |
| 60 min | Push day | Working day, or Easy day when improved sleep restores the longer suggestion |

- **Working day:** working weights, every set ends with **1 to 2 reps in reserve**.
- **Push day:** same, plus the **last set of each upper-body main lift** is taken to as many clean reps as possible. Squats, deadlifts and other lower-body lifts are never taken to AMRAP; they stay at 1 to 2 in reserve.
- **Easy day:** **same weights, one set fewer on every exercise**, stop 3 reps short of failure, and Burnout, Drop set and Eccentric modes are switched off. Load is kept because load is the signal that holds on to muscle in a deficit; volume is what gets cut.

**Rapid weight loss guard:** if the smart scale shows more than 1% of body weight lost in the last 7 days, the app shows a warning (eat more, get protein in) and Push days are downgraded to Working days until the rate drops. Set counts are not reduced.

The user can override the effort level with one tap. Easy-day sets are excluded from the progression history. There is no planned deload week.

## 10. Progression (weight selection)

**Last time** shows your most recent sets for the same exercise and variation, including easy days and bodyweight reps. Lock In calculates weight targets from your last weighted working session. Today and the lift export use the same set target. Changing the length or choosing Easy for the next workout leaves that target alone. When a Tonal activity has a Lock In template title, the budget in that title identifies the planned session. History still shows the time spent training.

The usual threshold is three working sets, including on four-set main lifts. Two sets qualify for accessory lifts, Pallof presses and reverse crunches on a 20-minute lift plan. Aero reverse crunches use three. The table uses `lo` and `hi` for the lower and upper ends of the rep range.

| Last time | Next time |
|---|---|
| Enough sets and every set reached `hi` at the same working weight | Weight up one step (below) |
| All sets reached `lo`, with fewer qualifying sets, mixed weights or reps below `hi` | Keep the working weight and build toward the target |
| Any set below `lo` (a fail), first time | Same weight, try again |
| A fail in each of the last two sessions, at the same or rising weight | Weight down 10% |
| More than 28 days since the last working sets for this exercise | Weight down 5% |
| Never done | User picks a weight they could do for `hi + 2` reps |

Reductions round to whole pounds. If that would leave the load unchanged or raise it, the target stays at the current weight and is labeled as a hold. Warm-up targets never exceed the working weight. Increases stop at the log’s 1,000 lb input limit.

Step sizes

| Step class | Increase |
|---|---|
| lower (squats, deadlift, glute bridge, RDL) | +5 lb |
| upper (presses, rows, pulldown, goblet and split squat) | +4 lb, or +2 lb under 60 lb |
| small (all isolation, abs) | +2 lb, or +1 lb under 20 lb |

"Weight" is the heaviest weight used in that session for that exercise, in whatever unit Tonal reports. Rep ranges are deliberately wide (6-10, 8-12) so progress can continue on reps for several weeks when a calorie deficit stalls load.

## 11. Lift day or cardio day, and the Aero sessions

A session is an Aero (cardio) day when either:
- there have been 3 or more lifting sessions this week (Monday start) and no Aero session yet, or
- fewer than 2 of the 6 patterns are rested.

Otherwise it is a lift day. The user can swap either way.

Aero day content (resistance levels are out of 10):

| | 20 min | 45 min | 60 min |
|---|---|---|---|
| Aero Pull, 8 x 40 s on / 20 s off, level 6-8 | yes | yes | yes |
| Aero Chop, 4 x 30/30 | yes | yes | yes |
| Aero Lunge, 6 x 30/30 | | yes | yes |
| Aero Twist, 6 x 30/30 | | yes | yes |
| Aero Pull, 6 x 60/30, level 5-7 | | yes | yes |
| Pallof Press, 2 x 10-12 per side | | yes | yes |
| Aero Mini Pull, 8 x 20/10, level 7-9 | | | yes |
| Aero Pull, 5 x 60/30, level 5-7 | | | yes |
| Reverse Crunch, 3 x 12-15 | yes | yes | yes |

Aero uses fixed levels and rounds on dedicated interval days.

On iPhone, opening an interval leaves it ready until you press Start. Viewing another exercise keeps the current countdown running. Starting a second interval pauses the first one at its remaining time. Each block has its own timer, including repeated Aero Pull blocks. If you log a rep-based set that starts rest, the active interval pauses. Resume continues that interval and ends the rest period.

### Swaps, dislikes and injuries

Any exercise can be swapped for another in the same group, with a reason:
- **Just today:** no lasting effect.
- **Don't like it:** counted. After 3 in 90 days the app offers to mark it "skip" and make the usual replacement the "go-to".
- **Pain or injury:** the exercise is excluded for 14 days, then returns automatically. After 2 in 90 days the app offers to mark it "skip".

Choose a replacement in the same group. The planner keeps the other exercises and their set counts. It can rearrange pairs to keep the bench setup practical. Completed sets stay with the original lift. Uncheck them first if you need to replace it.

## 12. Where this stands after the first outside review

**Weekly volume now.** Three 45-minute sessions a week: each pattern is a main lift about twice, so about **6 direct hard sets per pattern per week**, plus roughly 2.5 sets per week for each of the five isolation groups. Three 60-minute sessions: about **8 sets per pattern**, plus roughly 5 sets per isolation group. Legs get no isolation work.

**Changed after review 1**
- Spotter is the default on main lifts. Chains removed everywhere except the glute bridge. Burnout, Drop set and Eccentric moved off compound lifts.
- Rep ranges widened to 6-10 and 8-12. Flat 5% jumps replaced with step sizes by lift class. Layoff reset changed from -10% at 21 days to -5% at 28 days (the old rule reset every alternate variant, since alternates come around every 21 days).
- Barbell Back Squat added as a quad variant.
- 60-minute sessions add a 4th set on two main lifts and two more isolation exercises. The HIIT finisher on lift days is gone.
- Leg lifts always go first. 20-minute supersets rest 1:30. Compounds rest 2:00 at 45 and 60 minutes; isolation is supersetted to pay for it.
- Explicit 1 to 2 reps in reserve. AMRAP limited to upper-body main lifts.
- Easy days cut a set and keep the load. "2 sessions in 3 days" is no longer a fatigue trigger.
- Isolation is held back the day after its family's heavy work.
- Warm-up ramp before the first lift. Rapid weight loss warning from the scale.

**Deliberately not changed, with reasons**
- **Aero days stay interval-style.** The planner schedules conditioning separately from lifting.
- **No leg curls or leg extensions.** Skipping these exercises avoids a bench and strap change. Glute bridge stays as the second hip variant.
- **Back Squat was added but not made the default.** The claim that Tonal's cable angle makes it more stable than the front squat is plausible but untested by this user.
- **Fast weight loss does not cap sets at 3.** It only switches off AMRAP sets. Cutting volume while muscle is at risk seemed backwards.

**Still unverified or open**
1. With leg curls and extensions ruled out, is there a low-setup way to load the hamstrings at the knee or in a stretched position on a Tonal 2 (handles, bar or rope only, no ankle straps, balance not the limiter)? If not, how much is lost with deadlift + glute bridge only?
2. Whether the weights Tonal reports are per arm or combined, which changes what a "+5 lb" step really is.
3. 45-minute weeks still sit at about 6 sets per pattern. Is that enough here, or should a 45 drop one pattern to get 4 sets on the other three?
4. No calf, adductor or trap work. Does any of it matter for this goal?
5. No planned deload. Is the easy-day mechanism enough over months in a deficit?
6. Is the 1% per week weight-loss line the right trigger, and should the muscle-mass estimate from the scale be used at all given how noisy it is?

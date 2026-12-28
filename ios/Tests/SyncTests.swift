// Simulate transport outages against the disposable loopback server.
import Foundation

@MainActor final class LockAPI {
  let port = UInt16(CommandLine.arguments.last!)!
  var draftScope: UUID?
  var isPaired = true
  var reachable = true
  var lostReply = false
  var dropBeforeSending = false
  var interruptNextState = false
  var holdPriorState = false
  var lastState: Data?
  func preferLAN() {}
  func clearSession() { isPaired = false }
  func pair(code: String, name: String) async throws {}
  func get<T: Decodable>(_ path: String) async throws -> T {
    try await request(path, nil)
  }
  func post<T: Decodable, B: Encodable>(_ path: String, _ body: B) async throws -> T {
    try await request(path, try JSONEncoder().encode(body))
  }
  func request<T: Decodable>(_ path: String, _ body: Data?) async throws -> T {
    if path == "/api/state" && interruptNextState {
        interruptNextState = false
        throw LockAPIError(status: 0)
    }
    if body != nil && dropBeforeSending {
        dropBeforeSending = false
        throw LockAPIError(status: 0, requestNotSent: true)
    }
    guard reachable else { throw LockAPIError(status: 0) }
    if holdPriorState, path == "/api/state", let lastState {
        return try JSONDecoder().decode(T.self, from: lastState)
    }
    var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)" + path)!)
    if let body {
      req.httpMethod = "POST"
      req.httpBody = body
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    let (data, http) = try await URLSession.shared.data(for: req)
    if let response = http as? HTTPURLResponse, response.statusCode != 200 {
      throw LockAPIError(status: response.statusCode)
    }
    if path == "/api/state" { lastState = data }
    if lostReply && body != nil {
      lostReply = false
      throw LockAPIError(status: 0)
    }
    return try JSONDecoder().decode(T.self, from: data)
  }
}
struct LockAPIError: Error {
    let status: Int
    var requestNotSent = false
}
@main struct SyncTests {
  @MainActor static func main() async throws {
    let recap = """
    {"start":"2026-12-21","end":"2026-12-27","sunday":true,"sessions":3,
     "lifts":3,"aero":0,"minutes":92,"volumeLb":800,"previousVolumeLb":0,
     "muscles":[],"zoneMinutes":[0,0,0,0,0],"daysWithZones":0,"highlights":[],"next":"Rest"}
    """
    func summary(_ json: String) throws -> String {
      try JSONDecoder().decode(Dashboard.Coach.self, from: Data(json.utf8)).durationSummary
    }
    let old = try summary(recap)
    let combined = String(recap.dropLast()) + #","plannedMinutes":20,"recordedSeconds":4300}"#
    let mixed = try summary(combined)
    assert(old == "92 min estimated")
    assert(mixed == "72 min recorded  ·  20 min planned")
    let weekly = try JSONDecoder().decode(Dashboard.Coach.self, from: Data(recap.utf8))
    let untimed = RecapChoices(week: weekly)
    let priorRecap = recap.replacingOccurrences(of: #""sunday":true"#, with: #""sunday":false"#)
      .replacingOccurrences(of: #""previousVolumeLb":0"#, with: #""previousVolumeLb":700"#)
    let prior = try JSONDecoder().decode(Dashboard.Coach.self, from: Data(priorRecap.utf8))
    assert(RecapChoices(week: prior).summary(for: "A") == "You logged strength training last week. Recorded lifting volume was higher than the week before.")
    assert(untimed.options.isEmpty)
    assert(untimed.summary(for: "A") == nil)
    let choices = RecapChoices(week: try JSONDecoder().decode(Dashboard.Coach.self, from: Data(combined.utf8)))
    assert(choices.summary(for: "A\n") == "You logged strength training this week. Your log includes both timed and untimed workouts.")
    for unexpected in ["", "B", "A and B", "You slept zero hours.", "A. Your lifting volume went down."] {
      assert(choices.summary(for: unexpected) == nil)
    }
    let utc = TimeZone(secondsFromGMT: 0)!
    let date = ISO8601DateFormatter().date(from: "2026-12-14T00:30:00Z")!
    let entries = [
        ZoneRecord(start: date, end: date + 3600, seconds: [60, 120, 0, 240, 600]),
        ZoneRecord(start: date + 60, end: date + 3650, seconds: [60, 120, 0, 240, 540]),
        ZoneRecord(start: date + 4000, end: date + 4200, seconds: [60, 120, 0, 0, 0]),
        ZoneRecord(start: date - 29 * 86400, end: date - 28 * 86400, seconds: [0, 0, 60, 60, 0]),
        ZoneRecord(start: date, end: date + 200, seconds: [0, 0, 0, 2, 999]),
        ZoneRecord(start: date, end: date + 200, seconds: [0, 0, 0, 0, .infinity]),
        ZoneRecord(start: date + 86400, end: date + 86800, seconds: [60, 60, 60, 60, 60])
    ]
    let zones = ZoneRecord.summarize(entries, serverDay: "2026-12-14", timeZone: utc)
    assert(zones == [ZoneDay(date: "2026-12-14", zoneMinutes: [2,4,0,4,10])])
    let local = ZoneRecord.summarize(entries, serverDay: "2026-12-13", timeZone: TimeZone(identifier: "America/Los_Angeles")!)
    assert(local == [ZoneDay(date: "2026-12-13", zoneMinutes: [2,4,0,4,10])])
    let widget = WidgetSnapshot(updated: date, recovery: "Steady", readiness: 77, kind: "LIFT",
                                minutes: 45, title: "Example", weekDone: 1, doneToday: false)
    assert(widget.current(at: date) && !widget.current(at: widget.expires) && !widget.current(at: date - 120))
    assert(widget.nextRefresh(after: date) == min(date + 1800, widget.expires))
    assert(widget.nextRefresh(after: widget.expires - 60) == widget.expires)
    print("Health zone overlap, date boundaries, outliers, server timezone and daily widget expiry passed")
    let locked = TrainingStore()
    let unavailable = Data("synthetic unreadable draft".utf8)
    let file = DraftBackup.location(nil)
    try unavailable.write(to: file)
    await locked.activate()
    await locked.poll()
    await locked.refresh()
    await locked.poll(force: true)
    let preservedBackup = try Data(contentsOf: file)
    assert(locked.hasPendingEdits && locked.workout == nil && preservedBackup == unavailable)
    await locked.discardDraft()
    assert(locked.workout != nil && !locked.hasPendingEdits && !FileManager.default.fileExists(atPath: file.path))
    let first = TrainingStore()
    await first.activate()
    // Saving a template, even with a lost HTTP acknowledgement, must not
    // create a Live Activity. Other devices pick up and dismiss the same card.
    struct Preview: Decodable {
        struct Item: Decodable {
            struct Match: Decodable { let id: String }
            let key: String
            let match: Match
        }
        let items: [Item]
        let title: String
    }
    let plan = first.workout!.plan
    let todayBeforeSave = first.live!
    assert(first.canReviewTonal && first.workout?.goal != nil)
    let startReview = ReviewedWorkout(first.workout!, live: todayBeforeSave)
    assert(startReview.matches(first.workout, first.live))
    var newer = todayBeforeSave
    newer.revision += 1
    assert(!startReview.matches(first.workout, newer))
    newer = todayBeforeSave
    newer.day = "2000-01-01"
    assert(!startReview.matches(first.workout, newer))
    assert(!startReview.matches(nil, first.live) && !startReview.matches(first.workout, nil))
    let preview: Preview = try await first.api.get("/api/tonal/preview?\(plan.query)")
    let reviewed = Dictionary(uniqueKeysWithValues: preview.items.map { ($0.key,$0.match.id) })
    let stale = TrainingStore()
    await stale.activate()
    let interrupted = TrainingStore()
    await interrupted.activate()
    first.api.lostReply = true
    let savedTitle = try await first.saveToTonal(plan:plan,day:todayBeforeSave.day,revision:todayBeforeSave.revision,reviewed:reviewed)
    assert(savedTitle == preview.title && first.idleHandoff?.title == savedTitle)
    assert(!first.canReviewTonal && !first.tracking && first.activitySnapshot == nil)
    interrupted.api.dropBeforeSending = true
    do {
        _ = try await interrupted.saveToTonal(plan: plan, day: todayBeforeSave.day,
                                              revision: todayBeforeSave.revision, reviewed: reviewed)
        assertionFailure("A matching title from another phone confirmed an unsent request")
    } catch let error as LockAPIError { assert(error.status == 0) }
    var invalid = reviewed
    invalid[preview.items[0].key] = "no-longer-valid"
    do {
        _ = try await stale.saveToTonal(plan: plan, day: todayBeforeSave.day,
                                        revision: todayBeforeSave.revision, reviewed: invalid)
        assertionFailure("A rejected review claimed another phone’s receipt")
    } catch let error as LockAPIError { assert(error.status == 400) }
    assert(stale.idleHandoff?.title == savedTitle)
    let secondDevice = TrainingStore()
    await secondDevice.activate()
    assert(secondDevice.idleHandoff == first.idleHandoff && secondDevice.idleHandoff?.status == "sent")
    try await secondDevice.updateHandoff(key:secondDevice.idleHandoff!.key,dismiss:true)
    await first.poll(force:true)
    assert(first.idleHandoff == nil && first.canReviewTonal && first.live?.revision == todayBeforeSave.revision)
    print("Tonal approval, lost response, cross-device dismissal and idle timer passed")
    let item = first.workout!.exercises[0]
    let initial = first.live
    first.focusBlock(0)
    first.focusMovement(item)
    first.showActivity()
    await first.poll(force: true)
    first.startTracking(-1)
    assert(!first.tracking && first.activitySnapshot == nil && !first.displayingActivity)
    assert(first.timing == WorkoutTiming() && first.live == initial)
    let started = Date(timeIntervalSince1970: 1_800_000_000)
    first.startTracking(0, now: started)
    let fresh = first.activitySnapshot!
    assert(!fresh.token.isEmpty)
    first.editing = true
    assert(first.activitySnapshot?.token.isEmpty == true)
    first.editing = false
    assert(first.activitySnapshot == fresh)
    first.conflict = true
    assert(first.activitySnapshot?.token.isEmpty == true)
    first.conflict = false
    assert(first.activitySnapshot == fresh)
    let legacy = WorkoutAttributes(started: started, session: first.sessionKey!)
    assert(!legacy.canResume(fresh))
    let explicit = WorkoutAttributes(started: started, session: first.sessionKey!, userInitiated: true)
    assert(explicit.canResume(fresh))
    first.hideActivity()
    first.showActivity()
    first.startTracking(0, now: started + 120)
    assert(first.workoutStartedAt == started)
    first.finishTracking()
    assert(!first.tracking && !first.displayingActivity && first.live == initial)
    first.startTracking(0, now: started + 180)
    assert(first.activitySnapshot!.token != fresh.token)
    do {
        try await first.performWorkoutAction("completeSet", token: fresh.token)
        assertionFailure("An earlier workout's control was accepted after stopping")
    } catch is TrainingIssue {}
    assert(first.live == initial)
    print("Idle browsing, explicit starts, legacy previews and stale timer controls passed")
    first.startTracking(0)
    // A fold or foreground change can rebuild the screen between whole
    // seconds. Both panes must resume on the same boundaries and stop at zero.
    let origin = Date(timeIntervalSinceReferenceDate: 100)
    let tickEnd = origin.addingTimeInterval(2.25)
    let expected = [origin, origin + 0.25, origin + 1.25, tickEnd, tickEnd + 1]
    for timing in [WorkoutTiming(restEnd: tickEnd), WorkoutTiming(intervalEnd: tickEnd)] {
        // TimelineView needs a date following the deadline to publish zero.
        let dates = Array(timing.countdownDates(from: origin).prefix(6))
        assert(dates == expected && dates.dropLast().last == tickEnd)
        assert(Array(timing.countdownDates(from: expected[1]).prefix(5)) == Array(expected.dropFirst()))
        assert(Array(timing.countdownDates(from: tickEnd).prefix(2)) == [tickEnd])
        assert(Array(timing.countdownDates(from: tickEnd + 1).prefix(2)) == [tickEnd + 1])
    }
    let pausedTiming = WorkoutTiming(pausedSeconds: 2)
    assert(Array(pausedTiming.countdownDates(from: origin).prefix(2)) == [origin])
    first.timing.rest(45, for: item)
    let rest = first.activitySnapshot!
    assert(legacy.canResume(rest))
    assert(rest.exercise == item.name && rest.completed == 0 && rest.total == first.workout!.count)
    assert(rest.restEnd != nil && rest.intervalEnd == nil)
    first.timing.restEnd = rest.restEnd!.addingTimeInterval(15)
    assert(first.activitySnapshot!.restEnd!.timeIntervalSince(rest.restEnd!) == 15)
    first.stopActivity()
    assert(first.activitySnapshot == nil && first.timing.restEnd != nil)
    first.startTracking(0)
    first.api.reachable = false
    let row = SetEntry(w: "55.5", r: "6", done: true)
    first.edit(row, in: item, at: 0)
    first.editNotes(String(repeating: "a", count: 2_020))
    assert(first.live?.notes?.count == 2_000)
    first.editNotes("Hold for a second")
    let progress = first.activitySnapshot!
    assert(progress.completed == 1)
    assert(legacy.canResume(progress))
    let serialized = String(decoding: try JSONEncoder().encode(progress), as: UTF8.self)
    for key in ["weight", "notes", "readiness", "token", "reps", "customName"] {
      assert(!serialized.contains("\"" + key + "\""))
    }
    await first.save()
    try await Task.sleep(for: .milliseconds(400))
    let onDisk = try DraftBackup.load()!
    assert(first.offline && first.dirty && onDisk.live.rows(for: item)[0] == row)
    assert(onDisk.live.notes == "Hold for a second")
    let isolated = TrainingStore()
    isolated.api.draftScope = UUID()
    await isolated.activate()
    assert(!isolated.dirty && isolated.live?.checked == 0)
    let preserved = try DraftBackup.load()
    assert(preserved?.live.checked == 1)
    let second = TrainingStore()
    await second.activate()
    assert(!second.offline && !second.dirty && second.live?.checked == 1)
    assert(!second.tracking && second.activitySnapshot == nil)
    let cleared = try DraftBackup.load()
    assert(cleared == nil)
    print("Offline edit, relaunch, retry and local cleanup passed")
    second.api.lostReply = true
    second.edit(row, in: item, at: 1)
    await second.save()
    assert(second.dirty && second.offline)
    // An unfinished edit can keep the keyboard and remote controls locked.
    // Retry the already checked set without taking over the editor.
    second.editing = true
    await second.poll()
    assert(second.editing && !second.offline && !second.conflict && !second.dirty && second.live?.checked == 2)
    second.editing = false
    print("Lost acknowledgement recovered safely")
    let third = TrainingStore()
    await third.activate()
    assert(third.live?.notes == "Hold for a second")
    let staleDraft = third.live!
    second.edit(row, in: item, at: 2)
    await second.save()
    third.edit(SetEntry(w: "80", r: "7", done: true), in: item, at: 2)
    await third.save()
    assert(third.conflict && third.dirty && third.live?.rows(for: item)[2].w == "80")
    await third.discardDraft()
    assert(!third.conflict && !third.dirty && third.live?.rows(for: item)[2].w == "55.5")
    let newestDraft = third.live
    await third.change(to: Plan(kind: "LIFT", minutes: 60, effort: "normal"), reviewed: staleDraft)
    assert(third.live == newestDraft && third.warning?.contains("changed") == true)
    third.warning = nil
    third.editing = true
    do {
        try await third.swap(from: "deadlift", to: "rdl", reason: "today", reviewed: staleDraft)
        assertionFailure("Stale swap was accepted")
    } catch is TrainingIssue {}
    assert(third.editing && !third.busy)
    third.editing = false
    second.startTracking(1)
    third.startTracking(0)
    // A successful commit with a lost HTTP reply must still yield the original receipt.
    third.api.lostReply = true
    let logged = await third.log(notes: "Synthetic test")
    assert(!third.api.lostReply)
    assert(logged && third.dashboard?.week.done == 1)
    assert(third.result?.sets == 3 && third.result?.reps == 18)
    await second.poll()
    assert(second.live?.checked == 0 && second.dashboard?.week.done == 1)
    assert(second.live?.notes == nil)
    assert(third.activitySnapshot == nil && second.activitySnapshot == nil)
    print("Concurrent device conflict, explicit reload and post-log refresh passed")
    let aero: Workout = try await second.api.get("/api/session?kind=AERO&minutes=20")
    second.workout = aero
    let interval = aero.exercises[0]
    let start = Date(timeIntervalSince1970: 1000)
    second.startTracking(0)
    second.timing.toggle(interval, now: start)
    let deadline = second.activitySnapshot!.intervalEnd!
    second.timing.toggle(interval, now: start.addingTimeInterval(5))
    assert(second.activitySnapshot!.intervalPaused)
    let left = second.timing.remaining(for: interval, now: start.addingTimeInterval(95))
    assert(left == deadline.timeIntervalSince(start) - 5)
    second.timing.toggle(interval, now: start.addingTimeInterval(95))
    assert(second.activitySnapshot!.intervalEnd == deadline.addingTimeInterval(90))
    assert(second.timing.remaining(for: interval, now: deadline.addingTimeInterval(120)) == 0)
    second.focusBlock(0)
    assert(second.timing.remaining(for: interval, now: .now) == 0)
    let otherInterval = aero.exercises[1]
    second.focusMovement(otherInterval)
    assert(second.activitySnapshot?.exercise == otherInterval.name)
    second.focusMovement(interval)
    let finished = second.activitySnapshot!
    assert(finished.pausedSeconds == 0 && !finished.intervalPaused)
    second.timing.resetInterval(interval.id)
    assert(second.activitySnapshot?.token != finished.token)
    second.timing.toggle(interval)
    second.timing.toggle(interval)
    let savedSeconds = second.activitySnapshot!.pausedSeconds
    second.focusMovement(otherInterval)
    assert(second.activitySnapshot?.exercise == otherInterval.name)
    second.focusMovement(interval)
    assert(savedSeconds != nil && second.activitySnapshot?.pausedSeconds == savedSeconds)
    second.finishTracking()
    assert(second.activitySnapshot == nil && second.timing == WorkoutTiming())
    print("Activity progress, content privacy, rest, Aero pause, resume and completion passed")
    let remote = TrainingStore()
    await remote.activate()
    assert(remote.dashboard?.coach?.zoneMinutes.count == 5)
    assert(remote.dashboard?.recovery.load?.daysWithZones == 0)
    let lift: Workout = try await remote.api.get("/api/session?kind=LIFT&minutes=45")
    remote.workout = lift
    remote.startTracking(0)
    let before = remote.activitySnapshot!
    do {
        try await remote.performWorkoutAction("completeSet", token: before.token, reps: 0, pounds: 20)
        assertionFailure("Zero reps accepted")
    } catch is TrainingIssue {}
    assert(remote.live?.checked == 0)
    try await remote.performWorkoutAction("completeSet", token: before.token, reps: 8, pounds: 47.5)
    let posted: LiveWorkout = try await remote.api.get("/api/live")
    assert(posted.checked == 1 && posted.rows(for: lift.exercises.first!)[0] == SetEntry(w: "47.5", r: "8", done: true))
    do {
        try await remote.performWorkoutAction("completeSet", token: before.token)
        assertionFailure("Replayed action accepted")
    } catch is TrainingIssue {}
    let end = remote.timing.restEnd!
    let originalRest = remote.activitySnapshot!.token
    try await remote.performWorkoutAction("extendRest", token: originalRest, seconds: 30)
    assert(remote.timing.restEnd == end.addingTimeInterval(30))
    let extended = remote.activitySnapshot!.token
    assert(originalRest != extended)
    for stale in ["extendRest", "completeSet", "nextMove"] {
        do {
            try await remote.performWorkoutAction(stale, token: originalRest)
            assertionFailure("Outdated control accepted")
        } catch is TrainingIssue {}
    }
    // The user tapped Skip before the system displayed the longer countdown.
    try await remote.performWorkoutAction("skipRest", token: originalRest)
    assert(remote.timing.restEnd == nil && remote.live?.checked == 1)
    remote.timing.rest(45, for: lift.exercises[0])
    let later = remote.activitySnapshot!
    for token in [originalRest, extended] {
        do {
            try await remote.performWorkoutAction("skipRest", token: token)
            assertionFailure("An old tap canceled a later rest")
        } catch is TrainingIssue {}
    }
    assert(remote.activitySnapshot == later)
    try await remote.performWorkoutAction("skipRest", token: later.token)
    assert(remote.timing.restEnd == nil)
    try await remote.performWorkoutAction("nextMove", token: remote.activitySnapshot!.token)
    assert(remote.activitySnapshot?.exercise != before.exercise)
    remote.api.reachable = false
    try await remote.performWorkoutAction("completeSet", token: remote.activitySnapshot!.token)
    let pending = try DraftBackup.load()
    assert(remote.dirty && pending?.live.checked == 2)
    remote.api.reachable = true
    await remote.save()
    assert(!remote.dirty && !remote.conflict)
    let easy: Workout = try await remote.api.get("/api/session?kind=AERO&effort=easy&minutes=20")
    assert(easy.effort == "easy" && easy.exercises[0].lvl![0] < aero.exercises[0].lvl![0])
    await remote.change(to: easy.plan)
    remote.startTracking(0)
    try await remote.performWorkoutAction("toggleInterval", token: remote.activitySnapshot!.token)
    assert(remote.timing.intervalEnd != nil)
    try await remote.performWorkoutAction("toggleInterval", token: remote.activitySnapshot!.token)
    assert(remote.activitySnapshot!.intervalPaused)
    // The other screen finishes the timed movement while this phone is paused.
    let interruptedAero = (WorkoutAttributes(started: remote.workoutStartedAt!, session: remote.sessionKey!,
                                            userInitiated: true), remote.activitySnapshot!)
    // Switching the timed block keeps the earlier clock paused on the phone.
    // A restored activity can resume it and must retire it after a remote log.
    let timedMoves = remote.workout!.exercises.filter { $0.aero == true }
    let heldClock = remote.timing
    let frozen = heldClock.pausedSeconds!
    remote.timing.toggle(timedMoves[1])
    assert(remote.timing.remaining(for: timedMoves[0], now: .now + 30) == frozen)
    assert(remote.activitySnapshot?.exercise == timedMoves[1].name)
    let alternate = TrainingStore()
    alternate.activity.interrupted = (interruptedAero.0, remote.activitySnapshot!)
    await alternate.activate()
    assert(alternate.timing.remaining(for: timedMoves[0], now: .now + 30) == frozen)
    assert(alternate.activitySnapshot?.intervalEnd == remote.activitySnapshot?.intervalEnd)
    remote.timing = heldClock
    let identical = TrainingStore()
    identical.activity.interrupted = interruptedAero
    await identical.activate()
    assert(identical.workoutStartedAt == remote.workoutStartedAt && identical.timing == remote.timing)
    var fromWeb = remote.live!
    let cardio = remote.workout!.exercises
    fromWeb.set(SetEntry(done: true), for: cardio[0], at: 0)
    let _: LiveWorkout = try await remote.api.post("/api/live", fromWeb)
    await remote.poll()
    await alternate.poll()
    let initialSeconds = WorkoutTiming().remaining(for: timedMoves[0], now: .now)
    assert(alternate.timing.remaining(for: timedMoves[0], now: .now) == initialSeconds)
    assert(alternate.activitySnapshot?.intervalEnd != nil)
    let afterAero = remote.activitySnapshot!
    assert(afterAero.completed == 1 && remote.timing == WorkoutTiming() && afterAero.canComplete)
    assert(remote.workout!.blocks[afterAero.block].items[afterAero.movement].id == cardio[1].id)
    let relaunched = TrainingStore()
    relaunched.activity.interrupted = interruptedAero
    await relaunched.activate()
    assert(relaunched.activitySnapshot == afterAero && relaunched.timing == WorkoutTiming())
    print("Shared controls, stale tap rejection, explicit Siri reps, offline sets and Easy Aero passed")
    await remote.change(to: Plan(kind: "LIFT", minutes: 20, effort: "normal"))
    let short = remote.workout!
    let pair = short.blocks[0]
    assert(pair.isPair && pair.items.count == 2)
    let a = pair.items[0], b = pair.items[1]
    let follower = TrainingStore()
    await follower.activate()
    assert(!follower.tracking)
    follower.startTracking(0)
    let originalStart = follower.workoutStartedAt
    remote.startTracking(0)
    remote.edit(row, in: a, at: 0)
    assert(remote.activeMovement == 1 && remote.activitySnapshot?.exercise == b.name)
    // A text field can commit the same value again when the keyboard closes.
    remote.edit(row, in: a, at: 0)
    assert(remote.activeMovement == 1 && remote.activitySnapshot?.exercise == b.name)
    assert(remote.timing.restEnd == nil)
    await remote.save()
    let savedDraft = remote.live
    await follower.poll()
    assert(follower.activeMovement == 1 && follower.activitySnapshot?.exercise == b.name)
    let oldAction = follower.activitySnapshot!.token
    let interruptedPair = (WorkoutAttributes(started: originalStart!, session: follower.sessionKey!,
                                            userInitiated: true), follower.activitySnapshot!)
    remote.finishTracking()
    assert(!remote.tracking && remote.live == savedDraft && remote.live?.checked == 1)
    assert(remote.timing == WorkoutTiming() && remote.activitySnapshot == nil)
    do {
        _ = try await remote.activeCommandTarget()
        assertionFailure("Stopped timer still enabled a workout command")
    } catch is TrainingIssue {}
    remote.startTracking(0)
    assert(remote.activeMovement == 1)
    let message = try await remote.performWorkoutAction("completeSet", token: remote.activitySnapshot!.token)
    assert(remote.activitySnapshot?.exercise == a.name && remote.timing.restEnd != nil)
    assert(message.contains("Rest \(b.rest) seconds"))
    await follower.poll()
    assert(follower.activitySnapshot?.exercise == a.name && follower.workoutStartedAt == originalStart)
    assert(follower.live?.checked == 2 && follower.timing == WorkoutTiming())
    let resumedPair = TrainingStore()
    resumedPair.activity.interrupted = interruptedPair
    await resumedPair.activate()
    assert(resumedPair.workoutStartedAt == originalStart && resumedPair.activitySnapshot == follower.activitySnapshot)
    do {
        try await follower.performWorkoutAction("completeSet", token: oldAction)
        assertionFailure("An obsolete command advanced another set")
    } catch is TrainingIssue {}
    assert(follower.live?.checked == 2)
    follower.finishTracking()
    try await remote.performWorkoutAction("completeSet", token: remote.activitySnapshot!.token)
    assert(remote.activitySnapshot?.exercise == b.name && remote.timing.restEnd == nil)
    while remote.live!.checked < short.count {
        try await remote.performWorkoutAction("completeSet", token: remote.activitySnapshot!.token)
    }
    assert(remote.timing.restEnd == nil && remote.activitySnapshot?.canComplete == false)
    assert(remote.activitySnapshot?.hasNext == false)

    // A client may restore a fourth set from an earlier prescription.
    let completed = remote.live!
    var restored = completed
    restored.draft[a.id] = .lift(completed.rows(for: a) + [SetEntry(w: "32", r: "10")])
    remote.live = restored
    assert(remote.activitySnapshot?.completed == short.count)
    assert(remote.activitySnapshot?.total == short.count + 1)
    restored.set(SetEntry(w: "32", r: "10", done: true), for: a, at: a.rowCount)
    remote.live = restored
    let restoredLog = try LogEntry(workout: short, live: restored, notes: "")
    assert(remote.activitySnapshot?.completed == restoredLog.sets.count)
    assert(remote.activitySnapshot?.total == restoredLog.sets.count)
    remote.live = completed

    remote.edit(SetEntry(w: "30", r: "0", done: true), in: a, at: 0)
    assert(remote.live?.rows(for: a)[0].done == false)
    assert(remote.live?.rows(for: a)[0].r == "0")
    remote.edit(SetEntry(w: "30", r: "11"), in: a, at: 0)
    let rejected = await remote.log(notes: "Unchecked")
    assert(!rejected && remote.live?.uncheckedCount == 1 && remote.live?.rows(for: a)[0].w == "30")
    print("Paired rounds, resume, remote cues, final timer and unchecked draft protection passed")
    if let saved = third.result?.id {
        let _: Ack = try await third.api.post("/api/sessions/delete", ["id": saved])
        await third.refresh()
        assert(third.result == nil)
    } else { assertionFailure("Missing saved workout identifier") }

    // The server can commit a replacement before the reply or the next read
    // fails. Retrying must never submit the swap a second time.
    for loseReply in [false, true] {
        let client = TrainingStore()
        await client.activate()
        await client.change(to: short.plan)
        guard let source = client.workout?.exercises.first(where: { $0.alts?.isEmpty == false }),
              let replacement = source.alts?.first, let reviewed = client.live else {
            assertionFailure("Expected a swappable lift")
            return
        }
        client.startTracking(0)
        client.editing = true
        client.api.dropBeforeSending = true
        do {
            try await client.swap(from: source.key, to: replacement.key, reason: "today", reviewed: reviewed)
            assertionFailure("Both routes were unavailable")
        } catch is TrainingIssue {
            assert(!client.busy && client.pendingSwap == nil && client.live == reviewed && client.offline)
        }
        await client.poll(force: true)
        client.api.lostReply = loseReply
        client.api.interruptNextState = true
        try await client.swap(from: source.key, to: replacement.key, reason: loseReply ? "dislike" : "today", reviewed: reviewed)
        assert(client.pendingSwap?.confirmed == !loseReply && client.offline && client.busy)
        client.edit(row, in: source, at: 0)
        assert(client.live == reviewed && client.activitySnapshot?.token == "")
        if !loseReply {
            client.api.holdPriorState = true
            await client.poll()
            assert(client.busy && client.live == reviewed && client.pendingSwap?.confirmed == true)
            client.api.holdPriorState = false
        }
        await client.poll()
        assert(client.pendingSwap == nil && !client.busy && !client.offline && client.editing)
        assert(client.live?.revision == reviewed.revision + 1 && client.activitySnapshot?.token == "")
        assert(client.workout?.exercises.contains { $0.key == replacement.key } == true)
        if loseReply { assert(client.warning?.contains("counted") == true) }
        client.editing = false
        client.finishTracking()
    }
    // A later conflict must not consume the warning about an interrupted
    // request to rest a movement. Keep the correction until explicit reload.
    let resting = TrainingStore()
    await resting.activate()
    await resting.change(to: short.plan)
    guard let lift = resting.workout?.exercises.first(where: { $0.alts?.isEmpty == false }),
          let alt = lift.alts?.first, let beforeRest = resting.live else {
        assertionFailure("Expected an alternative for the rest check")
        return
    }
    resting.editing = true
    resting.api.lostReply = true
    resting.api.interruptNextState = true
    try await resting.swap(from: lift.key, to: alt.key, reason: "pain", reviewed: beforeRest)
    var remoteChange: LiveWorkout = try await resting.api.get("/api/live")
    remoteChange.notes = "Changed on another device"
    let savedElsewhere: LiveWorkout = try await resting.api.post("/api/live", remoteChange)
    await resting.poll()
    assert(resting.conflict && !resting.busy && resting.warning?.contains("two-week rest") == true)
    assert(resting.live == beforeRest && resting.editing)
    resting.editing = false
    await resting.discardDraft()
    assert(resting.live?.revision == savedElsewhere.revision && resting.live?.notes == remoteChange.notes)
    print("Interrupted swap reads, rest conflicts and lost replies recovered once")
  }
}

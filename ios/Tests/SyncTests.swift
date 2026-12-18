// Simulate transport outages against the disposable loopback server.
import Foundation

@MainActor final class LockAPI {
  let port = UInt16(CommandLine.arguments.last!)!
  var draftScope: UUID?
  var isPaired = true
  var reachable = true
  var lostReply = false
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
    guard reachable else { throw LockAPIError(status: 0) }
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
    if lostReply && body != nil {
      lostReply = false
      throw LockAPIError(status: 0)
    }
    return try JSONDecoder().decode(T.self, from: data)
  }
}
struct LockAPIError: Error { let status: Int }
@main struct SyncTests {
  @MainActor static func main() async throws {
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
    print("Health zone overlap, date boundaries, outliers, server timezone and daily widget expiry passed")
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
    let preview: Preview = try await first.api.get("/api/tonal/preview?\(plan.query)")
    let reviewed = Dictionary(uniqueKeysWithValues: preview.items.map { ($0.key,$0.match.id) })
    first.api.lostReply = true
    let savedTitle = try await first.saveToTonal(plan:plan,day:todayBeforeSave.day,revision:todayBeforeSave.revision,reviewed:reviewed)
    assert(savedTitle == preview.title && first.idleHandoff?.title == savedTitle)
    assert(!first.canReviewTonal && !first.tracking && first.activitySnapshot == nil)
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
    assert(second.dirty)
    await second.poll()
    assert(!second.conflict && !second.dirty && second.live?.checked == 2)
    print("Lost acknowledgement recovered safely")
    let third = TrainingStore()
    await third.activate()
    second.edit(row, in: item, at: 2)
    await second.save()
    third.edit(SetEntry(w: "80", r: "7", done: true), in: item, at: 2)
    await third.save()
    assert(third.conflict && third.dirty && third.live?.rows(for: item)[2].w == "80")
    await third.discardDraft()
    assert(!third.conflict && !third.dirty && third.live?.rows(for: item)[2].w == "55.5")
    second.startTracking(1)
    third.startTracking(0)
    let logged = await third.log(notes: "Synthetic test")
    assert(logged && third.dashboard?.week.done == 1)
    assert(third.result?.sets == 3 && third.result?.reps == 18)
    await second.poll()
    assert(second.live?.checked == 0 && second.dashboard?.week.done == 1)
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
    try await remote.performWorkoutAction("extendRest", token: remote.activitySnapshot!.token, seconds: 30)
    assert(remote.timing.restEnd == end.addingTimeInterval(30))
    try await remote.performWorkoutAction("skipRest", token: remote.activitySnapshot!.token)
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
    print("Shared controls, stale tap rejection, explicit Siri reps, offline sets and Easy Aero passed")
    await remote.change(to: Plan(kind: "LIFT", minutes: 20, effort: "normal"))
    let short = remote.workout!
    let pair = short.blocks[0]
    assert(pair.isPair && pair.items.count == 2)
    let a = pair.items[0], b = pair.items[1]
    remote.startTracking(0)
    remote.edit(row, in: a, at: 0)
    assert(remote.activeMovement == 1 && remote.activitySnapshot?.exercise == b.name)
    assert(remote.timing.restEnd == nil)
    await remote.save()
    let savedDraft = remote.live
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
    try await remote.performWorkoutAction("completeSet", token: remote.activitySnapshot!.token)
    assert(remote.activitySnapshot?.exercise == b.name && remote.timing.restEnd == nil)
    while remote.live!.checked < short.count {
        try await remote.performWorkoutAction("completeSet", token: remote.activitySnapshot!.token)
    }
    assert(remote.timing.restEnd == nil && remote.activitySnapshot?.canComplete == false)
    assert(remote.activitySnapshot?.hasNext == false)
    remote.edit(SetEntry(w: "30", r: "11"), in: a, at: 0)
    let rejected = await remote.log(notes: "Unchecked")
    assert(!rejected && remote.live?.uncheckedCount == 1 && remote.live?.rows(for: a)[0].w == "30")
    print("Paired rounds, resume, remote cues, final timer and unchecked draft protection passed")
  }
}

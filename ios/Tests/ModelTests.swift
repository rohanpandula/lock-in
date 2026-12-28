import Foundation

// Coupled to the loopback-only, throwaway instance started by models.test.js.
private struct CheckFailed: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

private func check(_ condition: Bool, _ message: String) throws {
    if !condition { throw CheckFailed(message) }
}

private struct Recorded: Decodable {
    struct Row: Decodable {
        let move: String
        let mode: String?
        let weight_lb: Double?
        let reps: Int
    }
    let sets: [Row]
}

@main private struct ModelTests {
    let port: UInt16

    static func main() async {
        do {
            guard let port = UInt16(CommandLine.arguments.last ?? "") else {
                throw CheckFailed("Use node --test ios/Tests/models.test.js")
            }
            try await ModelTests(port: port).run()
        } catch {
            FileHandle.standardError.write(Data("Model test failed: \(error)\n".utf8))
            exit(1)
        }
    }

    func api<T: Decodable>(_ path: String, _ body: Data? = nil, status: Int = 200) async throws -> T {
        let url = URL(string: "http://127.0.0.1:\(port)/api/\(path)")!
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        if let body {
            request.httpMethod = "POST"
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let actual = (response as? HTTPURLResponse)?.statusCode ?? 0
        try check(actual == status, "\(path) returned \(actual), expected \(status)")
        do { return try JSONDecoder().decode(T.self, from: data) }
        catch { throw CheckFailed("Could not decode \(path) as \(T.self): \(error)") }
    }

    func run() async throws {
        var row = SetEntry(w: "4", r: "8", done: true)
        for (value, weight) in [("4..5", true), ("8.5", false), ("8x", false), ("0x20", true),
                                ("3e2", true), ("000000000001", false), ("-", true), (".", true)] {
            row.done = true
            try check(!row.editNumber(value, weight: weight), "Accepted an incomplete number")
            try check(row == SetEntry(w: "4", r: "8"), "Kept a checkmark or sent malformed text")
        }
        try check(row.editNumber(".5", weight: true) && row.w == ".5", "Lost a leading decimal")
        try check(row.editNumber("47,5", weight: true) && row.w == "47.5", "Lost a decimal comma")
        try check(row.editNumber("9", weight: false) && row.r == "9" && !row.done, "Unexpected recheck")
        try check(row.editNumber("", weight: true) && row.w == "", "Could not clear a weight")

        let decoder = JSONDecoder()
        let previous = try decoder.decode(Exercise.Previous.self,
            from: Data(#"{"easy":true,"sets":[{"weight":null,"reps":12},{"weight":null,"reps":1}]}"#.utf8))
        try check(previous.easy == true && previous.sets.map(\.spoken) == ["12 reps", "1 rep"] &&
                  previous.sets.map(\.summary) == ["12 reps", "1 rep"], "Previous sets should describe bodyweight reps without pounds")
        let weighted = try decoder.decode(Exercise.Previous.self,
            from: Data(#"{"sets":[{"weight":47.5,"reps":8}]}"#.utf8))
        try check(weighted.sets.first?.spoken == "47.5 pounds for 8" && weighted.sets.first?.summary == "47.5 × 8",
                  "Existing servers should still show the last weighted set")

        let sample = Date(timeIntervalSince1970: 1_800_000_000)
        let cutoff = ContinuousClock.now
        let pulse = PulseWindow.Reading(bpm: 125, expires: cutoff)
        try check(pulse.visible(at: cutoff - .milliseconds(1)) == 125 && pulse.visible(at: cutoff) == nil &&
                  pulse.visible(at: cutoff + .milliseconds(1)) == nil, "Expired pulse visible during delayed redraw")
        try check(PulseWindow.remaining(for: sample, at: sample.addingTimeInterval(17.5)) == 2.5,
                  "A delayed Watch reading must keep the original expiry")
        try check(PulseWindow.remaining(for: sample, at: sample.addingTimeInterval(21)) == 0,
                  "A stale Watch reading must have no time left")
        try check(PulseWindow.remaining(for: sample, at: sample.addingTimeInterval(-1)) == 20,
                  "Clock skew must not extend the display window")

        let state: Dashboard = try await api("state")
        try check(state.today == state.live.day && !state.doneToday && !state.live.started, "Unexpected initial state")
        try check(state.recovery.source == "oura" && state.recovery.readiness == 84, "Expected synthetic Oura data")
        try check(state.minutes == [20, 45, 60], "Unexpected session durations")
        let duration = RecoveryFormat.sleep
        try check(duration.text(7.25) == "7h 15m" && duration.text(7.499) == "7h 30m", "Sleep precision changed")
        try check(duration.comparison(7.499, median: 7.5) == "At median", "Equal sleep times showed a change")
        try check(duration.comparison(7.25, median: 7.5) == "−15m vs median", "Sleep comparison lost its sign")
        try check(duration.comparison(7.51, median: 7.499) == "+1m vs median", "Mismatched rounded minutes")
        let score = RecoveryFormat.number("")
        try check(score.comparison(79, median: 79.04) == "At median", "Equal scores showed a change")
        try check(score.comparison(80, median: 75) == "+5 vs median", "Score comparison was incorrect")
        for minutes in state.minutes {
            let automatic: Workout = try await api("session?minutes=\(minutes)")
            try check(automatic.minutes == minutes, "Automatic session ignored duration")
            for kind in ["LIFT", "AERO"] {
                for effort in kind == "LIFT" ? ["easy", "normal", "push"] : ["normal"] {
                    let plan = Plan(kind: kind, minutes: minutes, effort: effort)
                    let session: Workout = try await api("session?\(plan.query)")
                    try check(session.plan == plan && session.count > 0, "Invalid session for \(plan.query)")
                    try check(Set(session.exercises.map(\.id)).count == session.exercises.count, "Duplicate exercise IDs")
                }
            }
        }

        // Long Aero sessions contain both timed intervals and weighted core work.
        let workout: Workout = try await api("session?kind=AERO&minutes=45")
        guard let interval = workout.exercises.first(where: { $0.aero == true }),
              let rounds = interval.rounds,
              let lift = workout.exercises.first(where: { $0.rowCount >= 2 }) else {
            throw CheckFailed("Expected a mixed Aero session")
        }
        var draft = state.live
        draft.plan = workout.plan
        draft.set(SetEntry(done: true), for: interval, at: 0)
        draft.set(SetEntry(w: "32.5", r: "11", done: true), for: lift, at: 0)
        draft.set(SetEntry(w: "33", r: "7", done: false), for: lift, at: 1)
        guard case .interval = draft.draft[interval.id], case .lift = draft.draft[lift.id] else {
            throw CheckFailed("Intervals must be objects and lift rows must be arrays")
        }
        let encoder = JSONEncoder()
        let payload = try encoder.encode(draft)
        let saved: LiveWorkout = try await api("live", payload)
        try check(saved.revision == draft.revision + 1 && saved.matches(draft), "Draft changed on write")
        let _: Ack = try await api("live", payload, status: 409)
        let remote: Dashboard = try await api("state")
        try check(remote.live == saved && saved.checked == 2, "Dashboard lost the draft")
        let live: LiveWorkout = try await api("live")
        try check(live == saved && live.rows(for: lift)[1].w == "33", "Unchecked edit did not sync")

        for row in [SetEntry(w: "-1", r: "10", done: true), SetEntry(w: "10", r: "2.5", done: true)] {
            var invalid = live
            invalid.set(row, for: lift, at: 0)
            do {
                _ = try LogEntry(workout: workout, live: invalid, notes: "", omitUnchecked: true)
                throw CheckFailed("Invalid checked set reached the log")
            } catch is TrainingIssue {}
        }
        try check(live.uncheckedCount == 1, "Blank rows counted as edits")
        do {
            _ = try LogEntry(workout: workout, live: live, notes: "")
            throw CheckFailed("Typed unchecked values were silently dropped")
        } catch is TrainingIssue {}
        let entry = try LogEntry(workout: workout, live: live, notes: "Test", omitUnchecked: true)
        let old = try JSONDecoder().decode(LogReceipt.self, from: Data(#"{"id":3}"#.utf8))
        let summary = WorkoutResult(title: workout.title, entry: entry, receipt: old)
        try check(summary.volume == 357.5 && summary.reps == 11 && summary.rounds == rounds &&
                  summary.sets == 1 && summary.records.isEmpty, "Incorrect legacy log totals")
        let response = Data(#"{"celebration":{"sets":2,"volume":358,"records":["New best"],"next":"Upper body"}}"#.utf8)
        let receipt = try JSONDecoder().decode(LogReceipt.self, from: response)
        let recap = WorkoutResult(title: workout.title, entry: entry, receipt: receipt)
        try check(recap.volume == 358 && recap.records == ["New best"] && recap.next == "Upper body",
                  "Missing server records or next plan")
        let log = try encoder.encode(entry)
        let _: Ack = try await api("log", log)
        let _: Ack = try await api("log", log, status: 409)
        let after: Dashboard = try await api("state")
        try check(after.doneToday && after.week.done == 1, "Log replay created a duplicate session")
        try check(after.live.draft.isEmpty && after.live.plan == nil && after.live.revision > live.revision,
                  "Completed draft was not cleared")
        let history: Recorded = try await api("v1/sets")
        try check(history.sets.count == 2, "An unchecked set was logged or a checked set was dropped")
        try check(history.sets.contains { $0.move == lift.key && $0.weight_lb == 32.5 && $0.reps == 11 },
                  "Checked lift was recorded incorrectly")
        try check(history.sets.contains { $0.move == interval.key && $0.mode == "aero" && $0.weight_lb == nil && $0.reps == rounds },
                  "Interval was recorded incorrectly")
        print("Passed dashboard, automatic and explicit sessions, draft sync, checked sets, intervals and replay rejection.")
    }
}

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
        let state: Dashboard = try await api("state")
        try check(state.today == state.live.day && !state.doneToday && !state.live.started, "Unexpected initial state")
        try check(state.recovery.source == "oura" && state.recovery.readiness == 84, "Expected synthetic Oura data")
        try check(state.minutes == [20, 45, 60], "Unexpected session durations")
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

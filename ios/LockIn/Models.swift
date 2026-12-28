import Foundation

struct Ack: Codable {}
struct Plan: Codable, Hashable {
    var kind: String
    var minutes: Int
    var effort: String
    var query: String { "kind=\(kind)&minutes=\(minutes)&effort=\(effort)" }
}

struct Workout: Codable {
    let title, why, kind, effort, autoEffort: String
    let effortLabel, effortHow, effortWhy: String?
    let minutes, est, benchSetups: Int
    let blocks: [Block]
    var equipment: String? = nil
    var goal: String? = nil
    var isBodyweight: Bool { equipment == "bodyweight" }
    struct Block: Codable, Identifiable {
        let superset: Bool
        let items: [Exercise]
        var id: String { items.map(\.id).joined(separator: "+") }
        var isPair: Bool { superset && items.count > 1 }

        // Resume the earliest unfinished round, even if its first lift is done.
        func pending(in live: LiveWorkout) -> Exercise? {
            items.compactMap { item in
                live.rows(for: item).firstIndex { !$0.done }.map { (index: $0, item: item) }
            }.min { $0.index < $1.index }?.item
        }

        func partner(of item: Exercise, at index: Int, in live: LiveWorkout) -> Exercise? {
            guard isPair else { return nil }
            return items.first { other in
                let rows = live.rows(for: other)
                return other.id != item.id && rows.indices.contains(index) && !rows[index].done
            }
        }
    }
    var plan: Plan { Plan(kind: kind, minutes: minutes, effort: effort) }
    var exercises: [Exercise] { blocks.flatMap(\.items) }
    var count: Int { exercises.reduce(0) { $0 + $1.rowCount } }

    func nextMovement(after item: Exercise, in live: LiveWorkout) -> Exercise? {
        guard let i = blocks.firstIndex(where: { $0.items.contains { $0.id == item.id } }) else { return nil }
        if let partner = blocks[i].items.first(where: { other in
            other.id != item.id && live.rows(for: other).contains { !$0.done }
        }) { return partner }
        for block in blocks.dropFirst(i + 1) + blocks.prefix(i) {
            if let next = block.pending(in: live) { return next }
        }
        return nil
    }

    // Called after marking the row. The same sequence drives the phone, Watch,
    // Live Activity and Siri. Completing the final row needs no timer.
    func following(_ item: Exercise, at index: Int, in live: LiveWorkout) -> (next: Exercise?, rest: Int) {
        guard let block = blocks.first(where: { $0.items.contains { $0.id == item.id } }) else { return (nil, 0) }
        if let partner = block.partner(of: item, at: index, in: live) { return (partner, 0) }
        let next = block.pending(in: live) ?? nextMovement(after: item, in: live)
        return (next, next == nil || item.aero == true ? 0 : item.rest)
    }
}

// A confirmation applies only to the workout and draft the person reviewed.
// A new prescription can arrive even when the draft revision stays the same.
struct ReviewedWorkout {
    let workout: Workout
    let day: String
    let revision: Int

    init(_ workout: Workout, live: LiveWorkout) {
        self.workout = workout
        day = live.day
        revision = live.revision
    }

    func matches(_ current: Workout?, _ live: LiveWorkout?) -> Bool {
        guard let current, current.plan == workout.plan,
              live?.revision == revision, live?.day == day else { return false }
        return current.blocks.map(\.id) == workout.blocks.map(\.id)
            && current.exercises.map(\.prescription) == workout.exercises.map(\.prescription)
    }
}

struct Exercise: Codable, Identifiable {
    let id, name, key: String
    let customName, target, pattern, bench, setup, mode, modeLabel: String?
    let straps, perSide, aero: Bool?
    let rest: Int
    let sets, rounds, work: Int?
    let reps, lvl: [Int]?
    let suggest: Suggestion?
    let warmup: [Warmup]?
    let alts: [Alternative]?
    let last: Previous?
    let lastPerformed: Previous?
    var previous: Previous? { lastPerformed ?? last }
    struct Suggestion: Codable { let weight: Double }
    struct Warmup: Codable { let pct, reps: Int; let weight: Double? }
    struct Alternative: Codable { let key, name: String; let bench: String? }
    struct Previous: Codable {
        let sets: [PastSet]
        let easy: Bool?
    }
    struct PastSet: Codable {
        let weight: Double?
        let reps: Int
        private var repetitions: String { reps == 1 ? "1 rep" : "\(reps) reps" }
        var summary: String { weight.map { "\($0.weightText) × \(reps)" } ?? repetitions }
        var spoken: String { weight.map { "\($0.weightText) pounds for \(reps)" } ?? repetitions }
    }
    var displayName: String { customName ?? name }
    var rowCount: Int { max(1, sets ?? 1) }
    var repRange: String { (reps ?? []).map(String.init).joined(separator: "–") }
    var prescription: String {
        if let rounds, let work {
            let level = lvl?.map(String.init).joined(separator: "–")
            return "\(rounds) × \(work)s · \(rest)s rest" + (level.map { " · level " + $0 } ?? "")
        }
        return "\(rowCount) × \(repRange)" + (perSide == true ? " per side" : "")
    }
}

// Use absolute deadlines so that closing the phone, locking it or suspending the
// app doesn't pause the clock. One exercise can have a running timer at a time.
struct WorkoutTiming: Codable, Equatable {
    var restEnd: Date?
    var intervalEnd: Date?
    var pausedSeconds: TimeInterval?
    var itemID: String?
    // Only one clock runs. Other blocks keep a remaining duration, keyed by
    // exercise ID because a long plan can repeat the same movement.
    var suspended: [String: TimeInterval]?

    // Refresh on the deadline's second boundaries. On iOS 27 TimelineView
    // holds the penultimate entry when its schedule runs out. Include one
    // date beyond zero so that it publishes the deadline. A clock that's
    // already finished or paused needs only the initial reading.
    func countdownDates(from start: Date) -> some Sequence<Date> {
        let end = restEnd ?? intervalEnd
        return sequence(first: start) { date in
            guard let end, start < end, date <= end else { return nil }
            return end.addingTimeInterval(1 - ceil(end.timeIntervalSince(date)))
        }
    }

    func pause(for id: String) -> TimeInterval? {
        if itemID == id, let pausedSeconds { return pausedSeconds }
        return suspended?[id]
    }

    mutating func stopClock() {
        self = WorkoutTiming(suspended: suspended)
    }

    mutating func suspend(now: Date = .now) {
        if let id = itemID, let left = pausedSeconds ?? intervalEnd?.timeIntervalSince(now) {
            if suspended == nil { suspended = [:] }
            suspended?[id] = max(0, left)
        }
        stopClock()
    }

    mutating func resetInterval(_ id: String) {
        if itemID == id && restEnd == nil { stopClock() }
        suspended?[id] = nil
        if suspended?.isEmpty == true { suspended = nil }
    }

    mutating func rest(_ seconds: Int, for item: Exercise, now: Date = .now) {
        suspend(now: now)
        restEnd = now.addingTimeInterval(TimeInterval(seconds))
        itemID = item.id
    }

    func remaining(for item: Exercise, now: Date) -> TimeInterval {
        let duration = TimeInterval((item.rounds ?? 1) * ((item.work ?? 0) + item.rest))
        let running = itemID == item.id ? intervalEnd?.timeIntervalSince(now) : nil
        return min(duration, max(0, pause(for: item.id) ?? running ?? duration))
    }

    // Use the same phase and button label in the local log, paired editor
    // and tabletop view. A full countdown alone cannot tell us it has started.
    struct IntervalClock: Equatable {
        enum Phase: String {
            case ready = "Ready", work = "Work", rest = "Rest", paused = "Paused", finished = "Finished"
        }
        let round, seconds: Int
        let phase: Phase

        var action: String? {
            switch phase {
            case .ready: "Start"
            case .work, .rest: "Pause"
            case .paused: "Resume"
            case .finished: nil
            }
        }
    }

    func clock(for item: Exercise, now: Date) -> IntervalClock {
        let work = item.work ?? 0
        let cycle = max(1, work + item.rest)
        let rounds = item.rounds ?? 1
        let left = Int(ceil(remaining(for: item, now: now)))
        guard left > 0 else { return .init(round: rounds, seconds: 0, phase: .finished) }
        let elapsed = max(0, rounds * cycle - left)
        let offset = elapsed % cycle
        let inWork = offset < work
        let phase: IntervalClock.Phase
        if pause(for: item.id) != nil { phase = .paused }
        else if itemID != item.id || intervalEnd == nil { phase = .ready }
        else { phase = inWork ? .work : .rest }
        return .init(round: elapsed / cycle + 1, seconds: (inWork ? work : cycle) - offset, phase: phase)
    }

    mutating func toggle(_ item: Exercise, now: Date = .now) {
        let left = remaining(for: item, now: now)
        guard left > 0 else { return }
        if intervalEnd != nil && itemID == item.id {
            intervalEnd = nil
            pausedSeconds = left
        } else {
            suspend(now: now)
            resetInterval(item.id)
            itemID = item.id
            intervalEnd = now.addingTimeInterval(left)
        }
    }
}

struct SetEntry: Codable, Equatable {
    var w: String? = ""
    var r: String? = ""
    var done = false
    var started: Bool { done || !(w ?? "").isEmpty || !(r ?? "").isEmpty }

    // The server accepts short numeric strings. Keep incomplete typing in the
    // editor and withdraw the checkmark until the user confirms the correction.
    mutating func editNumber(_ raw: String, weight: Bool) -> Bool {
        let text = raw.replacingOccurrences(of: ",", with: ".")
        let numeric = text.utf8.count < 12 && text.allSatisfy { "0123456789.-+".contains($0) }
        guard text.isEmpty || (numeric && (weight ? Double(text)?.isFinite == true : Int(text) != nil)) else {
            done = false
            return false
        }
        if weight { w = text } else { r = text }
        return true
    }
}

// The web client encodes timed intervals as one object, and lifts as arrays.
enum DraftRows: Codable, Equatable {
    case lift([SetEntry])
    case interval(SetEntry)

    var entries: [SetEntry] {
        switch self {
        case .lift(let rows): return rows
        case .interval(let row): return [row]
        }
    }
    init(from decoder: Decoder) throws {
        let box = try decoder.singleValueContainer()
        if let rows = try? box.decode([SetEntry].self) { self = .lift(rows) }
        else { self = .interval(try box.decode(SetEntry.self)) }
    }
    func encode(to encoder: Encoder) throws {
        var box = encoder.singleValueContainer()
        switch self {
        case .lift(let rows): try box.encode(rows)
        case .interval(let row): try box.encode(row)
        }
    }
}

struct LiveWorkout: Codable, Equatable {
    var day: String
    var revision: Int
    var plan: Plan?
    var draft: [String: DraftRows]
    var update: String?
    var notes: String?

    var entries: [SetEntry] { draft.values.flatMap(\.entries) }
    var started: Bool { entries.contains(where: \.started) || notes?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false }
    var checked: Int { entries.filter(\.done).count }
    var uncheckedCount: Int { entries.filter { $0.started && !$0.done }.count }

    // A restored draft can have more rows than the current prescription.
    // Count the same editable sets on the phone, Watch and Live Activity.
    func setCount(in workout: Workout) -> Int {
        workout.exercises.reduce(0) { $0 + rows(for: $1).count }
    }

    func rows(for item: Exercise) -> [SetEntry] {
        var rows = draft[item.id]?.entries ?? []
        if rows.count < item.rowCount {
            rows += Array(repeating: SetEntry(), count: item.rowCount - rows.count)
        }
        return rows
    }
    mutating func set(_ row: SetEntry, for item: Exercise, at index: Int) {
        var rows = rows(for: item)
        guard rows.indices.contains(index) else { return }
        rows[index] = row
        draft[item.id] = item.aero == true ? .interval(row) : .lift(rows)
    }
    func matches(_ other: LiveWorkout) -> Bool {
        day == other.day && plan == other.plan && draft == other.draft && (notes ?? "") == (other.notes ?? "")
    }
}

// The trainer records the session. A saved template alone never proves it ran.
struct TonalHandoff: Decodable, Equatable {
    let key, status, title, workout: String
    var requestId: UUID?
    let minutes: Int
    let sentAt: Double
    let autoSync: Bool
    let result: Result?

    struct Result: Decodable, Equatable {
        let sets: Int
        let minutes: Int?
        let next, headline, detail: String
        let id: Int
    }
    var completion: Result? { status == "completed" ? result : nil }
}

struct Dashboard: Decodable {
    let live: LiveWorkout
    let today: String
    let doneToday: Bool
    let next: Next
    let minutes: [Int]
    let week: Week
    var tonal: Tonal
    let recovery: Recovery
    let coach: Coach?
    let timeZone: String?
    let nudges: [Nudge]
    struct Next: Decodable { let minutes: Int }
    struct Tonal: Decodable {
        let configured: Bool
        var handoff: TonalHandoff? = nil
    }
    struct Recovery: Decodable {
        let level, reason: String
        let readiness, hrv, hours: Double?
        let oura, withings, bedHours: Double?
        let highLoad, hrvDip: Bool?
        let source: String?
        let load: Load?
        let baseline: Baseline?
        struct Baseline: Decodable {
            struct Metric: Decodable { let median: Double?; let usable: Bool?; let n: Int? }
            let hrv, readiness, sleep, ourahours: Metric?
        }
        struct Load: Decodable {
            let volumeLb, previousVolumeLb: Double
            let zoneMinutes: [Int]
            let daysWithZones: Int
            let muscles, reasons: [String]
        }
    }
    struct Coach: Decodable {
        let start, end: String
        let sunday: Bool
        let sessions, lifts, aero, minutes: Int
        let plannedMinutes: Int?
        let recordedSeconds: Double?
        let volumeLb, previousVolumeLb: Double
        let muscles: [String]
        let zoneMinutes: [Int]
        let daysWithZones: Int
        let readiness, sleepHours, hrv: Double?
        let highlights: [String]
        let next: String

        var durationSummary: String {
            guard sessions > 0 else { return "0 min" }
            // Older servers combine plan budgets and recorded time in minutes.
            guard let plannedMinutes, let recordedSeconds else {
                return minutes > 0 ? "\(minutes) min estimated" : "Time unavailable"
            }
            var parts: [String] = []
            if recordedSeconds > 0 {
                let rounded = Int((recordedSeconds / 60).rounded())
                parts.append((rounded > 0 ? "\(rounded)" : "<1") + " min recorded")
            }
            if plannedMinutes > 0 { parts.append("\(plannedMinutes) min planned") }
            return parts.isEmpty ? "Time unavailable" : parts.joined(separator: "  ·  ")
        }
    }
    struct Week: Decodable {
        let start: String
        let done: Int
        let sessions: [Day]
        struct Day: Decodable {
            let date: String
            var id: Int?
        }
    }
    struct Nudge: Decodable { let from, reason, text: String }
}

// Compare the rounded readings the user actually sees on Today and Body.
enum RecoveryFormat {
    case number(String), sleep

    private func units(_ value: Double) -> Double {
        switch self {
        case .number: return (value * 10).rounded(.toNearestOrEven)
        case .sleep: return (value * 60).rounded()
        }
    }

    private func text(units: Double) -> String {
        switch self {
        case .number(let suffix):
            return (units / 10).formatted(.number.precision(.fractionLength(0...1))) + suffix
        case .sleep:
            guard let minutes = Int(exactly: units) else { return "—" }
            return minutes >= 60 ? "\(minutes / 60)h \(minutes % 60)m" : "\(minutes)m"
        }
    }

    func text(_ value: Double) -> String { text(units: units(value)) }

    func comparison(_ value: Double, median: Double) -> String {
        let difference = units(value) - units(median)
        if difference == 0 { return "At median" }
        return (difference < 0 ? "−" : "+") + text(units: abs(difference)) + " vs median"
    }
}

// The model can prioritize a supported fact. Its generated prose is never
// shown, even when an invented measurement is written out in words.
struct RecapChoices: Equatable {
    let lead: String
    let options: [String]

    init(week: Dashboard.Coach) {
        let kind = week.aero == 0 ? "strength training" : week.lifts == 0 ? "Aero" : "both strength training and Aero"
        let period = week.sunday ? "this week" : "last week"
        lead = "You logged \(kind) \(period)."
        var facts: [String] = []
        if week.previousVolumeLb > 0, week.volumeLb > 0 {
            let comparison = week.volumeLb > week.previousVolumeLb ? "higher than" :
                week.volumeLb < week.previousVolumeLb ? "lower than" : "the same as"
            let prior = week.sunday ? "last week" : "the week before"
            facts.append("Recorded lifting volume was \(comparison) \(prior).")
        }
        if week.daysWithZones > 0, week.zoneMinutes.count == 5, week.zoneMinutes.suffix(2).contains(where: { $0 > 0 }) {
            facts.append("Your shared workouts included time in the upper heart rate zones.")
        }
        if (week.recordedSeconds ?? 0) > 0, (week.plannedMinutes ?? 0) > 0 {
            facts.append("Your log includes both timed and untimed workouts.")
        }
        if !week.muscles.isEmpty {
            let groups = week.muscles.map { $0.lowercased() }.formatted(.list(type: .and))
            facts.append("Your log includes work for \(groups).")
        }
        options = facts
    }

    init(workout: Workout, recovery: Dashboard.Recovery) {
        let training = workout.kind == "AERO" ? "Aero" : workout.isBodyweight ? "bodyweight" : "strength"
        let effort = workout.effort == "easy" ? "easy" : workout.effort == "push" ? "push" : "regular"
        lead = "Today’s \(training) plan uses \(effort) effort."
        var facts: [String] = []
        if workout.effort != workout.autoEffort { facts.append("You changed the suggested effort.") }
        if recovery.source == "oura" { facts.append("Today’s recovery estimate uses Oura readings.") }
        if recovery.source == "withings" { facts.append("Today’s recovery estimate uses Withings readings.") }
        if recovery.highLoad == true { facts.append("Your recent training load is flagged for review.") }
        if workout.blocks.contains(where: \.isPair) { facts.append("Alternate the paired exercises before resting.") }
        if workout.kind == "AERO" { facts.append("The Aero intervals alternate work and rest.") }
        options = facts
    }

    private var labeled: [(id: String, text: String)] {
        zip("ABCDEFGHIJKLMNOPQRSTUVWXYZ", options).map { (String($0), $1) }
    }
    var prompt: String {
        ([lead] + labeled.map { "\($0.id). \($0.text)" }).joined(separator: "\n")
    }
    func summary(for output: String) -> String? {
        let id = output.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let choice = labeled.first(where: { $0.id == id }) else { return nil }
        return lead + " " + choice.text
    }
}

struct TrainingIssue: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

struct LogEntry: Encodable, Equatable {
    var requestId: UUID?
    let day, kind, effort, notes: String
    let revision, minutes: Int
    let sets: [WorkingSet]
    struct WorkingSet: Encodable, Equatable {
        let key: String
        let weight: Double?
        let reps: Int
        let mode: String?
    }

    init(workout: Workout, live: LiveWorkout, notes: String, omitUnchecked: Bool = false) throws {
        guard live.uncheckedCount == 0 || omitUnchecked else {
            throw TrainingIssue("Review the unchecked sets with numbers before logging.")
        }
        day = live.day
        revision = live.revision
        self.notes = notes
        kind = workout.kind
        minutes = workout.minutes
        effort = workout.effort
        var result: [WorkingSet] = []
        for item in workout.exercises {
            for row in live.rows(for: item) where row.done {
                if let rounds = item.rounds, item.aero == true {
                    result.append(WorkingSet(key: item.key, weight: nil, reps: rounds, mode: "aero"))
                    continue
                }
                guard let reps = Int(row.r ?? ""), (1...500).contains(reps) else {
                    throw TrainingIssue("Check \(item.displayName). Each finished set needs 1–500 whole reps.")
                }
                var weight: Double?
                if let w = row.w, !w.isEmpty {
                    guard let value = Double(w), (0...1000).contains(value) else {
                        throw TrainingIssue("Check the weight for \(item.displayName).")
                    }
                    weight = value
                }
                result.append(WorkingSet(key: item.key, weight: weight, reps: reps, mode: item.mode))
            }
        }
        guard result.count == live.checked else {
            throw TrainingIssue("The plan changed. Review your checked sets before logging.")
        }
        sets = result
    }
}

struct LogReceipt: Decodable {
    var id: Int?
    struct Celebration: Decodable {
        let sets: Int
        let volume: Double
        let records: [String]
        let next: String
    }
    let celebration: Celebration?
}

struct WorkoutResult {
    let id: Int?
    let day, title: String
    let sets, reps, rounds: Int
    let volume: Double
    let records: [String]
    let next: String?

    init(title: String, entry: LogEntry, receipt: LogReceipt) {
        id = receipt.id
        day = entry.day
        self.title = title
        let lifts = entry.sets.filter { $0.mode != "aero" }
        sets = lifts.count
        reps = lifts.reduce(0) { $0 + $1.reps }
        rounds = entry.sets.filter { $0.mode == "aero" }.reduce(0) { $0 + $1.reps }
        volume = receipt.celebration?.volume ?? lifts.reduce(0) { $0 + ($1.weight ?? 0) * Double($1.reps) }
        records = receipt.celebration?.records ?? []
        next = receipt.celebration?.next
    }
}

extension Double {
    var weightText: String { formatted(.number.locale(Locale(identifier: "en_US_POSIX")).grouping(.never).precision(.fractionLength(0...3))) }
}

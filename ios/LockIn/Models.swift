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
    struct Suggestion: Codable { let weight: Double }
    struct Warmup: Codable { let pct, reps: Int; let weight: Double? }
    struct Alternative: Codable { let key, name: String; let bench: String? }
    struct Previous: Codable { let sets: [PastSet] }
    struct PastSet: Codable { let weight: Double; let reps: Int }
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

struct SetEntry: Codable, Equatable {
    var w: String? = ""
    var r: String? = ""
    var done = false
    var started: Bool { done || !(w ?? "").isEmpty || !(r ?? "").isEmpty }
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

    var entries: [SetEntry] { draft.values.flatMap(\.entries) }
    var started: Bool { entries.contains(where: \.started) }
    var checked: Int { entries.filter(\.done).count }
    var uncheckedCount: Int { entries.filter { $0.started && !$0.done }.count }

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
        day == other.day && plan == other.plan && draft == other.draft
    }
}

// The trainer records the session. A saved template alone never proves it ran.
struct TonalHandoff: Decodable, Equatable {
    let key, status, title, workout: String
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
        let volumeLb, previousVolumeLb: Double
        let muscles: [String]
        let zoneMinutes: [Int]
        let daysWithZones: Int
        let readiness, sleepHours, hrv: Double?
        let highlights: [String]
        let next: String
    }
    struct Week: Decodable {
        let start: String
        let done: Int
        let sessions: [Day]
        struct Day: Decodable { let date: String }
    }
    struct Nudge: Decodable { let from, reason, text: String }
}

struct TrainingIssue: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

struct LogEntry: Encodable {
    let day, kind, effort, notes: String
    let revision, minutes: Int
    let sets: [WorkingSet]
    struct WorkingSet: Encodable {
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
    struct Celebration: Decodable {
        let sets: Int
        let volume: Double
        let records: [String]
        let next: String
    }
    let celebration: Celebration?
}

struct WorkoutResult {
    let title: String
    let sets, reps, rounds: Int
    let volume: Double
    let records: [String]
    let next: String?

    init(title: String, entry: LogEntry, receipt: LogReceipt) {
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

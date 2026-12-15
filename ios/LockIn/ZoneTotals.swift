import Foundation

struct ZoneDay: Codable, Equatable {
    let date: String
    let zoneMinutes: [Int]
}

// A workout can be recorded simultaneously by more than one app. Prefer
// the most complete zone record. Never invent a zone from a raw pulse.
struct ZoneRecord {
    let start, end: Date
    let seconds: [Double]

    static func summarize(_ workouts: [Self], serverDay: String, timeZone: TimeZone) -> [ZoneDay] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = calendar
        formatter.timeZone = timeZone
        formatter.dateFormat = "yyyy-MM-dd"
        guard let today = formatter.date(from: serverDay),
              let lower = calendar.date(byAdding: .day, value: -27, to: today),
              let upper = calendar.date(byAdding: .day, value: 1, to: today) else { return [] }
        var accepted: [Self] = []
        var byDay: [String: [Double]] = [:]
        let credible = workouts.filter {
            $0.start >= lower && $0.start < upper && $0.start < $0.end &&
            $0.seconds.count == 5 && $0.seconds.allSatisfy { $0.isFinite && $0 >= 0 } &&
            $0.seconds.reduce(0,+) <= min(86400, $0.end.timeIntervalSince($0.start) + 1)
        }
        for workout in credible.sorted(by: { $0.seconds.reduce(0,+) > $1.seconds.reduce(0,+) }) {
            guard !accepted.contains(where: { $0.start < workout.end && workout.start < $0.end }) else { continue }
            accepted.append(workout)
            let date = formatter.string(from: workout.start)
            var total = byDay[date] ?? [Double](repeating: 0, count: 5)
            for i in 0..<5 { total[i] += workout.seconds[i] }
            byDay[date] = total
        }
        return byDay.keys.sorted().compactMap { date in
            guard let totals = byDay[date] else { return nil }
            let minutes = totals.map { Int(($0 / 60).rounded()) }
            guard (1...1440).contains(minutes.reduce(0,+)) else { return nil }
            return ZoneDay(date: date, zoneMinutes: minutes)
        }
    }
}

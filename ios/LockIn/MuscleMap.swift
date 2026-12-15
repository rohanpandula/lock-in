import SwiftUI

// Template layers share a coordinate system with the website. See scripts/ios-anatomy.mjs.
struct MuscleMap: View {
    let workout: Workout
    private static let area = [
        "Hamstrings and glutes": "Hams", "Quads": "Quads", "Chest": "Chest",
        "Lats": "Lats", "Upper back": "Back", "Shoulders": "Shoulders"
    ]
    private var targets: [String] {
        workout.exercises.compactMap { $0.pattern.flatMap { Self.area[$0] } }
    }
    private func shape(_ name: String) -> some View {
        Image("muscle-" + name.lowercased()).renderingMode(.template)
            .resizable().scaledToFit()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text("Targets").kicker()
                Spacer()
                Text(targets.joined(separator: " · "))
                    .font(.system(.caption, design: .monospaced, weight: .bold)).textCase(.uppercase)
                    .foregroundStyle(Color.lime).multilineTextAlignment(.trailing)
            }
            ZStack {
                shape("body").foregroundStyle(Color(white: 0.32))
                ForEach(targets, id: \.self) { target in shape(target).foregroundStyle(Color.lime) }
            }.frame(maxWidth: .infinity).frame(height: 198).accessibilityHidden(true)
        }
        .trainingCard()
    }
}

struct WeekStrip: View {
    let day: String
    let week: Dashboard.Week
    private var calendar: Calendar {
        var cal = Calendar(identifier: .iso8601)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        return cal
    }
    private var formatter: DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = calendar.timeZone
        f.dateFormat = "yyyy-MM-dd"
        return f
    }

    private func title(_ day: Date) -> String {
        let f = formatter
        f.dateFormat = "EEEE, MMM d"
        return f.string(from: day)
    }

    var body: some View {
        let date = formatter
        if let start = date.date(from: week.start), let today = date.date(from: day) {
            VStack(spacing: 14) {
                HStack {
                    Text(title(today))
                        .font(.subheadline.weight(.medium)).foregroundStyle(Color.muted)
                    Spacer()
                    Text("Wk \(calendar.component(.weekOfYear, from: today))").kicker()
                }
                HStack(spacing: 2) {
                    ForEach(0..<7, id: \.self) { number in
                        if let value = calendar.date(byAdding: .day, value: number, to: start) {
                            let isToday = value == today
                            let trained = week.sessions.contains { $0.date == date.string(from: value) }
                            VStack(spacing: 5) {
                                Text(["M","T","W","T","F","S","S"][number])
                                    .font(.system(.caption2, design: .monospaced, weight: .medium))
                                Text("\(calendar.component(.day, from: value))")
                                    .font(.system(.headline, design: .monospaced, weight: .semibold))
                                Circle().fill(trained ? Color.lime : .clear)
                                    .overlay(Circle().strokeBorder(isToday ? Color.lime : .clear, lineWidth: 1.5))
                                    .frame(width: 6, height: 6)
                            }
                            .foregroundStyle(isToday ? Color.white : trained ? Color.lime : Color.muted)
                            .frame(maxWidth: .infinity)
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(date.string(from: value) + (isToday ? ", today" : "") + (trained ? ", workout logged" : ""))
                        }
                    }
                }
            }
        }
    }
}

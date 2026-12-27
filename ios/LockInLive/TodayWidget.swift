import SwiftUI
import WidgetKit

private struct DailyEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot?

    static var preview: Self {
        let now = Date()
        return Self(date: now, snapshot: WidgetSnapshot(
            updated: now, recovery: "Ready", readiness: 84, kind: "LIFT", minutes: 45,
            title: "Full Body", weekDone: 3, doneToday: false, weekStart: "2026-01-05",
            activeDays: ["2026-01-05", "2026-01-06", "2026-01-08"], today: "2026-01-09"
        ))
    }
}

private struct DailyProvider: TimelineProvider {
    func placeholder(in context: Context) -> DailyEntry { .preview }

    func getSnapshot(in context: Context, completion: @escaping (DailyEntry) -> Void) {
        completion(context.isPreview ? .preview : latest())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<DailyEntry>) -> Void) {
        let now = latest()
        if let day = now.snapshot {
            let expired = DailyEntry(date: day.expires, snapshot: nil)
            completion(Timeline(entries: [now, expired], policy: .after(day.nextRefresh(after: now.date))))
        } else {
            // The device may simply be locked while WidgetKit requests its timeline.
            completion(Timeline(entries: [now], policy: .after(now.date.addingTimeInterval(WidgetSnapshot.refreshInterval))))
        }
    }

    private func latest() -> DailyEntry {
        let now = Date()
        let saved = WidgetSnapshot.read().flatMap { $0.current(at: now) ? $0 : nil }
        return DailyEntry(date: now, snapshot: saved)
    }
}

struct LockInToday: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WidgetSnapshot.widgetKind, provider: DailyProvider()) { entry in
            TodayCard(entry: entry)
                .containerBackground(for: .widget) {
                    LinearGradient(colors: [Color(white: 0.115), Color(white: 0.048)],
                                   startPoint: .topLeading, endPoint: .bottomTrailing)
                }
                .widgetURL(URL(string: "lockin://today"))
        }
        .configurationDisplayName("Lock In")
        .description("Today’s workout, recovery and progress this week.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge,
                            .accessoryInline, .accessoryCircular, .accessoryRectangular])
    }
}

private extension WidgetSnapshot {
    var plan: String { title.isEmpty ? training : title }
    var training: String {
        if onTonal == true { return "Custom" }
        return kind == "AERO" ? "Aero" : "Lift"
    }
    var symbol: String { kind == "AERO" ? "waveform.path.ecg" : "dumbbell.fill" }
    var weekSummary: String { "\(weekDone) this week" }
    var recoveryLabel: String { recovery?.capitalized ?? "No reading" }
}

private struct TodayCard: View {
    let entry: DailyEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.widgetRenderingMode) private var mode
    @Environment(\.showsWidgetContainerBackground) private var background
    @Environment(\.redactionReasons) private var redactions

    // StandBy, tinted Home Screens and Lock Screen accessories supply their own contrast.
    private var fullColor: Bool { mode == .fullColor && background }
    private var foreground: Color { fullColor ? .white : .primary }
    private var accent: Color { fullColor ? Color(red: 0.799, green: 0.927, blue: 0.315) : .primary }

    var body: some View {
        Group {
            if let day = entry.snapshot, !redactions.contains(.privacy) {
                content(day).privacySensitive()
            } else {
                empty
            }
        }
        .foregroundStyle(foreground)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: family == .accessoryCircular ? .center : .leading)
        .monospacedDigit()
    }

    @ViewBuilder private func content(_ day: WidgetSnapshot) -> some View {
        switch family {
        case .accessoryInline:
            let plan = day.onTonal == true ? "Ready on Tonal · \(day.minutes) min" :
                "\(day.training) · \(day.minutes) min · \(day.recoveryLabel)"
            Label(day.doneToday ? "Logged · \(day.weekSummary)" : plan,
                  systemImage: day.doneToday ? "checkmark.circle.fill" : day.symbol)
                .lineLimit(1).minimumScaleFactor(0.82)
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 0) {
                    Image(systemName: day.doneToday ? "checkmark.circle.fill" : day.symbol)
                        .font(.caption).widgetAccentable()
                    Text(day.doneToday ? "\(day.weekDone)" : "\(day.minutes)").font(.headline.bold())
                    Text(day.doneToday ? "wk" : "min").font(.caption2)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(day.doneToday ? "Logged today, \(day.weekSummary)" : "\(day.plan), \(day.minutes) minutes")
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Label(day.doneToday ? "Logged today" : "\(day.training) · \(day.minutes) min",
                      systemImage: day.doneToday ? "checkmark.circle.fill" : day.symbol)
                    .font(.headline).widgetAccentable()
                Text(day.doneToday ? day.weekSummary : day.plan).font(.subheadline)
                Text(day.recoveryLabel + (day.readiness.map { " · \($0) readiness" } ?? "")).font(.caption)
            }.lineLimit(1).minimumScaleFactor(0.76)
        case .systemMedium:
            medium(day)
        case .systemLarge:
            ViewThatFits(in: .vertical) {
                large(day).frame(minHeight: 258)
                medium(day)
            }
        default:
            // The same family can appear in a wider landscape or StandBy slot.
            ViewThatFits(in: .horizontal) {
                medium(day).frame(minWidth: 235)
                small(day)
            }
        }
    }

    private func small(_ day: WidgetSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                brand
                Spacer(minLength: 2)
                if let score = day.readiness {
                    ReadinessRing(score: score, accent: accent).frame(width: 34, height: 34)
                }
            }
            Spacer(minLength: 0)
            Text(day.doneToday ? "Logged" : day.plan)
                .font(.system(.title3, design: .rounded, weight: .bold))
                .lineLimit(2).minimumScaleFactor(0.64)
            Text((day.doneToday ? day.weekSummary : "\(day.minutes) min") + " · " + day.recoveryLabel)
                .font(.caption.weight(.medium)).lineLimit(1).minimumScaleFactor(0.66)
            if !day.doneToday {
                Text(day.weekSummary).font(.caption2).opacity(0.76).lineLimit(1)
            }
            WeekMarks(day: day, accent: accent, expanded: false, foreground: foreground)
        }
    }

    private func updatedTime(_ day: WidgetSnapshot) -> some View {
        ViewThatFits(in: .horizontal) {
            Text("Updated \(day.updated, style: .time)").fixedSize()
            Text(day.updated, style: .time)
        }
        .font(.caption).lineLimit(1).minimumScaleFactor(0.8).opacity(0.78)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Updated \(day.updated.formatted(date: .omitted, time: .shortened))")
    }

    private func medium(_ day: WidgetSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 4) {
                brand.fixedSize()
                Spacer(minLength: 3)
                ViewThatFits(in: .horizontal) {
                    Text(day.weekSummary).fixedSize()
                    Label("\(day.weekDone)", systemImage: "calendar")
                }
                .font(.caption.weight(.medium)).opacity(0.78).lineLimit(1)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(day.weekSummary)
                Text("·").accessibilityHidden(true)
                updatedTime(day)
            }
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(day.doneToday ? "Logged today" : day.plan)
                        .font(.system(.title2, design: .rounded, weight: .bold))
                        .lineLimit(2).minimumScaleFactor(0.68)
                    Text(day.doneToday ? "Workout complete" : "\(day.training) · \(day.minutes) min")
                        .font(.subheadline).opacity(0.78)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                VStack(spacing: 4) {
                    if let score = day.readiness {
                        ReadinessRing(score: score, accent: accent).frame(width: 50, height: 50)
                    } else {
                        Image(systemName: "moon.zzz").font(.title2)
                    }
                    Text(day.recoveryLabel).font(.caption.bold()).lineLimit(1).minimumScaleFactor(0.7)
                }.frame(maxWidth: 88)
            }
            .frame(maxHeight: .infinity)
            WeekMarks(day: day, accent: accent, expanded: false, foreground: foreground)
        }
    }

    private func large(_ day: WidgetSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                brand
                Spacer()
                updatedTime(day)
            }
            Spacer(minLength: 0)
            VStack(alignment: .leading, spacing: 4) {
                Label(day.doneToday ? "Logged today" : "\(day.training) · \(day.minutes) min", systemImage: day.doneToday ? "checkmark.circle.fill" : day.symbol)
                    .font(.subheadline.weight(.semibold)).foregroundStyle(accent).widgetAccentable()
                Text(day.doneToday ? "Workout complete" : day.plan)
                    .font(.system(.largeTitle, design: .rounded, weight: .bold))
                    .lineLimit(2).minimumScaleFactor(0.65)
            }
            Spacer(minLength: 0)
            HStack(spacing: 14) {
                if let score = day.readiness {
                    ReadinessRing(score: score, accent: accent).frame(width: 62, height: 62)
                } else {
                    Image(systemName: "moon.zzz").font(.title).frame(width: 62)
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(day.readiness == nil ? "Recovery" : "Oura readiness").font(.caption).opacity(0.75)
                    Text(day.recoveryLabel).font(.title3.bold()).lineLimit(1).minimumScaleFactor(0.75)
                }
                Spacer(minLength: 0)
            }
            .padding(12)
            .background(foreground.opacity(0.075), in: RoundedRectangle(cornerRadius: 18))
            Spacer(minLength: 0)
            Text(day.weekSummary).font(.subheadline.bold())
            WeekMarks(day: day, accent: accent, expanded: true, foreground: foreground)
        }
    }

    private var brand: some View {
        HStack(spacing: 5) {
            Image(systemName: "dumbbell.fill")
            Text("LOCK IN").tracking(0.7)
        }
        .font(.system(.caption, design: .rounded, weight: .heavy))
        .lineLimit(1).minimumScaleFactor(0.76).foregroundStyle(accent).widgetAccentable()
        .accessibilityElement(children: .ignore).accessibilityLabel("Lock In")
    }

    @ViewBuilder private var empty: some View {
        switch family {
        case .accessoryInline: Label("Open Lock In", systemImage: "dumbbell.fill")
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "dumbbell.fill").accessibilityLabel("Open Lock In")
            }
        case .accessoryRectangular:
            Label("Open Lock In", systemImage: "dumbbell.fill").font(.headline)
        default:
            VStack(alignment: .leading, spacing: 10) {
                brand
                Text(redactions.contains(.privacy) ? "Unlock to view" : "Open for today’s plan")
                    .font(.headline.bold()).lineLimit(2).minimumScaleFactor(0.74)
            }
        }
    }
}

private struct ReadinessRing: View {
    let score: Int
    let accent: Color

    var body: some View {
        GeometryReader { geo in
            let size = min(geo.size.width, geo.size.height)
            let weight = max(3, size * 0.09)
            ZStack {
                Circle().stroke(accent.opacity(0.18), lineWidth: weight)
                Circle().trim(from: 0, to: min(1, max(0, Double(score) / 100)))
                    .stroke(accent, style: StrokeStyle(lineWidth: weight, lineCap: .round))
                    .rotationEffect(.degrees(-90)).widgetAccentable()
                Text("\(score)").font(.system(size: size * 0.36, weight: .bold, design: .rounded))
                    .lineLimit(1).minimumScaleFactor(0.75)
            }
            .padding(weight / 2)
        }
        .accessibilityElement(children: .ignore).accessibilityLabel("Oura readiness \(score) out of 100")
    }
}

private struct WeekMarks: View {
    let day: WidgetSnapshot
    let accent: Color
    let expanded: Bool
    let foreground: Color

    private struct Mark {
        let weekday: String
        let date: Int
        let logged: Bool
        let current: Bool
    }

    private var marks: [Mark] {
        guard let start = day.weekStart else { return [] }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.dateFormat = "yyyy-MM-dd"
        guard let first = formatter.date(from: start) else { return [] }
        return (0..<7).compactMap { offset in
            guard let date = calendar.date(byAdding: .day, value: offset, to: first) else { return nil }
            let key = formatter.string(from: date)
            return Mark(weekday: calendar.veryShortWeekdaySymbols[calendar.component(.weekday, from: date) - 1],
                        date: calendar.component(.day, from: date), logged: day.activeDays.contains(key),
                        current: key == day.today)
        }
    }

    var body: some View {
        let values = marks
        if !values.isEmpty {
            HStack(spacing: expanded ? 8 : 4) {
                ForEach(values.indices, id: \.self) { index in
                    let value = values[index]
                    VStack(spacing: 5) {
                        if expanded {
                            Text(value.weekday).font(.caption2).opacity(0.7)
                            Text("\(value.date)").font(.subheadline.bold())
                                .foregroundStyle(value.current ? accent : foreground)
                        }
                        Capsule().fill(value.logged ? accent : accent.opacity(0.16))
                            .frame(height: expanded ? 7 : 5)
                            .overlay(Capsule().strokeBorder(value.current ? accent : .clear, lineWidth: 1.3))
                            .widgetAccentable(value.logged || value.current)
                    }
                    .frame(maxWidth: .infinity)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(value.weekday) \(value.date)\(value.current ? ", today" : "")\(value.logged ? ", workout logged" : "")")
                }
            }
        }
    }
}

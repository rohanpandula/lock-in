import SwiftUI
import Charts

// A workout day is a server calendar date. Parsing it as a UTC instant would
// show the preceding day on devices west of Greenwich.
private let insightDay: DateFormatter = {
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_US_POSIX")
    format.calendar = Calendar(identifier: .gregorian)
    format.dateFormat = "yyyy-MM-dd"
    return format
}()

func dayLabel(_ day: String) -> String {
    insightDay.date(from: day)?.formatted(date: .abbreviated, time: .omitted) ?? day
}

private func removalNote(_ note: String?) -> String {
    guard let note else { return "" }
    let text = note.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    return text.isEmpty ? "" : "\n" + String(text.prefix(80)) + (text.count > 80 ? "…" : "")
}

private func number(_ value: Double) -> String {
    value.formatted(.number.precision(.fractionLength(0...1)))
}

private func signed(_ value: Double) -> String {
    let sign = value < 0 ? "−" : value > 0 ? "+" : ""
    return sign + number(abs(value))
}

private struct InsightRemoval: Encodable { let id: Int }
private struct InsightRequest: Encodable {}

private struct InsightHistory: Decodable {
    let sessions: [InsightSession]
    let next: String?
}

private struct InsightSession: Decodable, Identifiable {
    struct Move: Decodable {
        struct Work: Decodable {
            let weight: Double?
            let reps: Int?
            var label: String {
                guard let reps else { return "Done" }
                if let weight { return "\(number(weight)) lb × \(reps)" }
                return "\(reps) reps"
            }
        }
        let name: String
        let custom: Bool
        let mode: String?
        let sets: [Work]
        var detail: String {
            sets.map { set in
                if mode == "aero", let rounds = set.reps { return "\(rounds) \(rounds == 1 ? "round" : "rounds")" }
                return set.label
            }.joined(separator: "   ·   ")
        }
    }

    let id: Int
    let date, kind, source: String
    let title, notes, effort: String?
    let minutes: Int?
    let duration_s, volume: Double?
    let moves: [Move]

    var name: String {
        let text = title ?? (kind == "AERO" ? "Aero HIIT" : "Workout")
        return source == "manual" ? text.components(separatedBy: " · ")[0] : text
    }

    var removalDetails: String {
        let details = [name, dayLabel(date), summary].filter { !$0.isEmpty }.joined(separator: " · ")
        let effect = source == "tonal"
            ? "\nThis removes it from Lock In. It stays on Tonal and may return on the next sync." : ""
        return details + removalNote(notes) + effect
    }

    var summary: String {
        var parts = [String]()
        if let elapsed = duration_s, elapsed > 0 {
            let rounded = Int((elapsed / 60).rounded())
            parts.append(rounded > 0 ? "\(rounded) min" : "<1 min")
        } else if let minutes, minutes > 0 {
            parts.append(source == "tonal" ? "\(minutes) min" : "\(minutes) min plan")
        }
        let count = moves.filter { $0.mode != "aero" }.flatMap(\.sets).compactMap(\.reps).count
        let rounds = moves.filter { $0.mode == "aero" }.flatMap(\.sets).compactMap(\.reps).reduce(0, +)
        if rounds > 0 { parts.append(rounds == 1 ? "1 round" : "\(rounds) rounds") }
        if count > 0 { parts.append(count == 1 ? "1 set" : "\(count) sets") }
        if let volume, volume > 0 { parts.append("\(number(volume.rounded())) lb volume") }
        if effort == "easy" { parts.append("Easy") }
        return parts.joined(separator: " · ")
    }
}

struct HistoryScreen: View {
    @EnvironmentObject var store: TrainingStore
    @State private var sessions: [InsightSession]?
    @State private var nextPage: String?
    @State private var historyLoadID = UUID()
    @State private var loadingEarlier = false
    @State private var removal: InsightSession?
    @State private var deleting = false
    @State private var failed = false
    @State private var selected: Int?
    @State private var expanded = Set<Int>()

    var body: some View {
        Group {
            if let sessions, !sessions.isEmpty {
                let current = sessions.first(where: { $0.id == selected }) ?? sessions[0]
                ScrollViewReader { scroll in
                    TrainingPanes { split in
                        LazyVStack(alignment: .leading, spacing: 14) {
                            ForEach(sessions) { session in
                                workout(session, split: split, active: current.id == session.id)
                                    .id(session.id)
                            }
                            if nextPage != nil {
                                Button(loadingEarlier ? "Loading…" : "Show earlier workouts") {
                                    Task { await load(earlier: true) }
                                }
                                .buttonStyle(.bordered).tint(Color.lime)
                                .disabled(loadingEarlier || deleting)
                            }
                        }
                        .onAppear {
                            // Keep a selected workout in sight when the two panes collapse.
                            if let selected { scroll.scrollTo(selected, anchor: .top) }
                        }
                    } secondary: { split in
                        if split {
                            VStack(alignment: .leading, spacing: 12) {
                                heading(current)
                                breakdown(current)
                            }
                            .trainingCard()
                            .id("detail-\(current.id)")
                            .onChange(of: current.id) { _, id in scroll.scrollTo("detail-\(id)", anchor: .top) }
                        }
                    }
                }
            } else {
                ScrollView {
                    if sessions != nil {
                        ContentUnavailableView("No workouts yet", systemImage: "dumbbell",
                            description: Text("Log a workout on Today or sync Tonal in Setup."))
                    } else if failed {
                        ContentUnavailableView("Couldn’t load history", systemImage: "wifi.exclamationmark",
                            description: Text("Pull down to retry."))
                    } else {
                        ProgressView().frame(maxWidth: .infinity).padding(18)
                    }
                }
            }
        }
        .background(Color.ink)
        .navigationTitle("History")
        .task(id: store.changeID) { await load() }
        .refreshable { await load() }
        .alert(item: $removal) { session in
            Alert(title: Text("Delete workout?"), message: Text(session.removalDetails),
                  primaryButton: .destructive(Text("Delete")) { Task { await remove(session) } },
                  secondaryButton: .cancel())
        }
    }

    private func load(earlier: Bool = false) async {
        guard !earlier || (!loadingEarlier && nextPage != nil) else { return }
        let id = UUID()
        historyLoadID = id
        loadingEarlier = earlier
        defer { if id == historyLoadID { loadingEarlier = false } }
        do {
            let suffix = earlier ? nextPage.map { "?before=\($0)" } ?? "" : ""
            let result: InsightHistory = try await store.api.get("/api/history" + suffix)
            guard historyLoadID == id, store.paired, !Task.isCancelled else { return }
            let previous = earlier ? sessions ?? [] : []
            let known = Set(previous.map(\.id))
            let rows = previous + result.sessions.filter { !known.contains($0.id) }
            if !rows.contains(where: { $0.id == selected }) {
                selected = rows.first?.id
                if let selected { expanded.insert(selected) }
            }
            expanded.formIntersection(rows.map(\.id))
            sessions = rows
            nextPage = result.next
            failed = false
        } catch {
            guard historyLoadID == id, store.paired, !Task.isCancelled else { return }
            failed = true
            store.report(error)
        }
    }

    private func remove(_ session: InsightSession) async {
        guard !deleting, !store.busy, !store.hasPendingEdits else { return }
        deleting = true
        defer { deleting = false }
        do {
            let _: Ack = try await store.api.post("/api/sessions/delete", InsightRemoval(id: session.id))
            if store.result?.id == session.id { store.result = nil }
            sessions?.removeAll { $0.id == session.id }
            await store.refresh()
        } catch { store.report(error) }
    }

    @ViewBuilder private func workout(_ session: InsightSession, split: Bool, active: Bool) -> some View {
        if split {
            Button {
                selected = session.id
                expanded.insert(session.id)
            } label: {
                heading(session)
                    .trainingCard()
                    .overlay(RoundedRectangle(cornerRadius: 19).strokeBorder(active ? Color.lime : .clear, lineWidth: 2))
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(active ? .isSelected : [])
        } else {
            DisclosureGroup(isExpanded: Binding(get: { expanded.contains(session.id) }, set: { open in
                if open {
                    selected = session.id
                    expanded.insert(session.id)
                } else {
                    expanded.remove(session.id)
                }
            })) {
                breakdown(session).padding(.top, 10)
            } label: {
                heading(session)
            }
            .tint(Color.lime)
            .trainingCard()
        }
    }

    private func heading(_ session: InsightSession) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("\(dayLabel(session.date)) · \(session.source == "tonal" ? "Tonal" : "Logged")",
                  systemImage: session.kind == "AERO" ? "figure.run" : "dumbbell.fill")
                .font(.caption.weight(.semibold)).foregroundStyle(Color.lime)
            Text(session.name).font(.title3.bold())
            if !session.summary.isEmpty {
                Text(session.summary).font(.subheadline.monospacedDigit()).foregroundStyle(Color.muted)
            }
        }
        .multilineTextAlignment(.leading)
    }

    private func breakdown(_ session: InsightSession) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(session.moves.indices, id: \.self) { index in
                let move = session.moves[index]
                Divider()
                VStack(alignment: .leading, spacing: 5) {
                    Text(move.name).font(.subheadline.weight(.semibold))
                    if move.custom || move.mode != nil {
                        Text([move.custom ? "Custom" : nil, move.mode?.capitalized].compactMap { $0 }.joined(separator: " · "))
                            .font(.caption).foregroundStyle(Color.muted)
                    }
                    Text(move.detail)
                        .font(.callout.monospacedDigit()).foregroundStyle(Color.lime)
                }
                .accessibilityElement(children: .combine)
            }
            if let notes = session.notes, !notes.isEmpty { Text(notes).font(.callout) }
            Button(role: .destructive) { removal = session } label: {
                Label("Delete workout", systemImage: "trash").font(.subheadline)
            }
            .frame(minHeight: 44)
            .disabled(deleting || store.busy || store.hasPendingEdits)
            if store.hasPendingEdits {
                Text("Sync your active workout before deleting an entry.").font(.caption).foregroundStyle(Color.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Recovery

private struct InsightState: Decodable {
    struct Sensor: Decodable {
        let value: Double
        let unit: String?
        let d7, d30: Double?
    }
    struct Reading: Decodable {
        let weight, bodyfat, muscle: Sensor?
        let errors: [String]?
        let at: Double?
        let ouraHistory: [String: InsightBaseline]?
    }
    struct Bridge: Decodable {
        let configured: Bool
        let fields: [String: String]
    }
    struct Tonal: Decodable {
        struct Status: Decodable { let at: Double? }
        let configured: Bool
        let status: Status?
    }
    let today: String
    let recovery: InsightRecovery
    let next: Dashboard.Next
    let ha: Bridge
    let body: Reading?
    let bodyError: String?
    let tonal: Tonal
    var shots: [InsightShot]
    var shotsNext: String?
    var lastAddedShot: InsightShot?
}

private struct InsightBaseline: Decodable {
    struct Night: Decodable { let date: String; let value: Double }
    let n: Int
    let median: Double
    let usable: Bool
    let series: [Night]?
}

private struct InsightRecovery: Decodable {
    let source: String?
    let level, reason: String
    let rebound, mismatch: Bool
    let readiness, oura, hours, withings, wakeups, bedHours: Double?
    let excluded: [String]
    let baseline: [String: InsightBaseline]

    var headline: String {
        if rebound { return "Easy effort" }
        switch level {
        case "steady": return "No fatigue flag"
        case "tired": return "Higher fatigue"
        default: return "No current readings"
        }
    }
}

private struct InsightTrend: View {
    struct Point: Identifiable {
        let id: Date
        let score: Double
        let run: Int
    }
    let points: [Point]
    let baseline: InsightBaseline
    @Binding var cursor: Date?
    @Environment(\.dynamicTypeSize) private var typeSize

    init(baseline: InsightBaseline, today: String, current: Double?, cursor: Binding<Date?>) {
        self.baseline = baseline
        _cursor = cursor
        var nights = baseline.series ?? []
        if let current { nights.append(.init(date: today, value: current)) }
        var result = [Point]()
        var run = 0
        for night in nights {
            guard let date = insightDay.date(from: night.date) else { continue }
            // Keep gaps visible when the ring skipped a night.
            if let last = result.last,
               Calendar.current.dateComponents([.day], from: last.id, to: date).day != 1 { run += 1 }
            result.append(Point(id: date, score: night.value, run: run))
        }
        points = result
    }

    private var selected: Point? {
        guard let cursor else { return points.last }
        return points.min { abs($0.id.timeIntervalSince(cursor)) < abs($1.id.timeIntervalSince(cursor)) }
    }

    var body: some View {
        if let selected, points.count > 1 {
            VStack(alignment: .leading, spacing: 10) {
                TrainingLine {
                    Text("Oura readiness").font(.headline)
                } trailing: {
                    Text("\(selected.id.formatted(.dateTime.month(.abbreviated).day()))  \(number(selected.score))")
                        .font(.subheadline.bold().monospacedDigit()).foregroundStyle(Color.lime)
                }
                Chart {
                    if baseline.usable {
                        RuleMark(y: .value("Median", baseline.median))
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4])).foregroundStyle(Color.muted)
                    }
                    ForEach(points) { point in
                        LineMark(x: .value("Night", point.id), y: .value("Readiness", point.score),
                                 series: .value("Consecutive nights", point.run))
                            .foregroundStyle(Color.lime)
                        PointMark(x: .value("Night", point.id), y: .value("Readiness", point.score))
                            .foregroundStyle(point.id == selected.id ? Color.white : Color.lime)
                            .symbolSize(point.id == selected.id ? 60 : 16)
                    }
                }
                .chartYScale(domain: 0...100)
                .chartXAxis {
                    AxisMarks(values: .automatic(desiredCount: typeSize.isAccessibilitySize ? 2 : 4)) {
                        AxisValueLabel(format: .dateTime.month(.abbreviated).day())
                    }
                }
                .chartYAxis { AxisMarks(values: [0, 50, 100]) }
                .chartXSelection(value: $cursor)
                .chartGesture { proxy in
                    SpatialTapGesture().onEnded { tap in
                        proxy.selectXValue(at: tap.location.x)
                    }.simultaneously(with: DragGesture(minimumDistance: 12).onChanged { drag in
                        if abs(drag.translation.width) > abs(drag.translation.height) {
                            proxy.selectXValue(at: drag.location.x)
                        }
                    })
                }
                .frame(height: 154)
                if baseline.usable {
                    Text("Median \(number(baseline.median)) across \(baseline.n) prior nights")
                        .font(.caption).foregroundStyle(Color.muted)
                }
            }
        }
    }
}

private struct InsightRecoveryCard: View {
    let state: InsightState
    @Binding var cursor: Date?
    @ScaledMetric(relativeTo: .title3) private var readingWidth: CGFloat = 82
    private var recovery: InsightRecovery { state.recovery }

    private func readings<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: 8) { content() }
                .frame(minWidth: readingWidth * 3 + 16)
            VStack(alignment: .leading, spacing: 12) { content() }
        }
    }

    private func reading(_ name: String, _ value: Double?, key: String? = nil, format: RecoveryFormat = .number("")) -> some View {
        let typical = key.flatMap { recovery.baseline[$0] }
        return VStack(alignment: .leading, spacing: 4) {
            Text(name).font(.caption).foregroundStyle(Color.muted)
            Text(value.map(format.text) ?? "—")
                .font(.title3.bold().monospacedDigit())
            if let value, value > 0, let typical, typical.usable {
                Text(format.comparison(value, median: typical.median))
                    .font(.caption2).foregroundStyle(Color.muted)
                Text("\(format.text(typical.median)) · \(typical.n) nights")
                    .font(.caption2).foregroundStyle(Color.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    var body: some View {
        let primary = recovery.source == "oura"
        let fallback = recovery.source == "withings"
        VStack(alignment: .leading, spacing: 14) {
            Label(primary ? "Oura · Recovery estimate" : fallback ? "Withings · Recovery estimate" : "Recovery estimate",
                  systemImage: "moon.stars.fill")
                .font(.subheadline.weight(.semibold)).foregroundStyle(Color.lime)
            Text(recovery.headline).font(.title.bold())
            if recovery.source != nil {
                Text("Suggested workout · \(state.next.minutes) min")
                    .font(.headline)
            }
            Text(recovery.reason).font(.callout).foregroundStyle(Color.muted)
            if fallback {
                Text("Using Withings until Oura updates.").font(.callout)
            }
            if let reference = state.body?.ouraHistory?["readiness"] ?? recovery.baseline["readiness"] {
                InsightTrend(baseline: reference, today: state.today, current: recovery.readiness, cursor: $cursor)
            }
            if primary {
                Text("Latest readings").font(.subheadline.bold()).accessibilityAddTraits(.isHeader)
                readings {
                    reading("Readiness", recovery.readiness, key: "readiness")
                    reading("Sleep score", recovery.oura, key: "sleep")
                    reading("Asleep", recovery.hours, key: "ourahours", format: .sleep)
                }
                if !recovery.baseline.values.contains(where: \.usable) {
                    Text("Comparisons need seven dated nights in the past four weeks, including one in the last three nights.")
                        .font(.caption).foregroundStyle(Color.muted)
                }
            }
            if fallback || recovery.withings != nil || recovery.bedHours != nil || recovery.wakeups != nil {
                Divider()
                Text(primary ? "Withings · For comparison" : "Withings").font(.headline)
                readings {
                    reading("Sleep score", recovery.withings)
                    reading("Wake-ups", recovery.wakeups)
                    reading("Stage total", recovery.bedHours, format: .sleep)
                }
                if recovery.mismatch {
                    Text("Sleep durations differ by over an hour. Only Oura informs this estimate.")
                        .font(.caption).foregroundStyle(Color.muted)
                }
            }
            if !recovery.excluded.isEmpty {
                Text("Stale or invalid readings excluded · " + recovery.excluded.map { state.ha.fields[$0] ?? $0 }.joined(separator: ", "))
                    .font(.caption).foregroundStyle(.orange)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .trainingCard()
    }
}

// MARK: - Body

private struct InsightStrength: Decodable {
    let overall, upper, lower, core: Double?
}

private struct InsightShot: Decodable, Identifiable {
    let id: Int
    let date, kind: String
    let dose, note: String?

    var label: String { [kind, dose ?? ""].filter { !$0.isEmpty }.joined(separator: " · ") }
    var removalLabel: String {
        let detail = dose.flatMap { $0.isEmpty ? nil : " · " + $0 } ?? ""
        return "Remove \(kind) shot from \(dayLabel(date))" + detail
    }
}

private struct EarlierShots: Decodable {
    let shots: [InsightShot]
    let next: String?
}

private struct InsightShotInput: Encodable {
    let kind, dose, date: String
    let requestId: UUID
}

struct BodyScreen: View {
    @EnvironmentObject var store: TrainingStore
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .title) private var metricWidth: CGFloat = 142
    @State private var cursor: Date?
    @State private var state: InsightState?
    @State private var strength: InsightStrength?
    @State private var strengthChecked = false
    @State private var loadID = UUID()
    @State private var refreshing = false
    @State private var failed = false
    @State private var adding = false
    @State private var deleting = false
    @State private var removal: InsightShot?
    @State private var loadingShots = false
    @State private var shotConfirmation: String?

    var body: some View {
        Group {
            if let state {
                TrainingPanes { _ in
                    VStack(alignment: .leading, spacing: 14) {
                        if state.ha.configured {
                            InsightRecoveryCard(state: state, cursor: $cursor)
                        } else {
                            Label("Connect Home Assistant for Oura, Withings and body measurements.",
                                  systemImage: "house").trainingCard()
                        }
                        if let recovery = store.dashboard?.recovery { LoadReview(recovery: recovery) }
                    }
                } secondary: { _ in
                    VStack(alignment: .leading, spacing: 14) {
                        if state.ha.configured { composition(state) }
                        if state.tonal.configured { strengthView }
                        shotLog(state)
                    }
                }
            } else {
                ScrollView {
                    if failed {
                        ContentUnavailableView("Couldn’t load readings", systemImage: "wifi.exclamationmark",
                            description: Text("Pull down to retry."))
                    } else {
                        ProgressView().frame(maxWidth: .infinity).padding(18)
                    }
                }
            }
        }
        .background(Color.ink)
        .navigationTitle("Body")
        .task(id: store.changeID) { if !refreshing { await load() } }
        .refreshable {
            // Replacing the readings can recreate the scrolling pane. Allow
            // the score request to finish even when that cancels the gesture.
            await Task { await refreshReadings() }.value
        }
        .sheet(isPresented: $adding) {
            if let day = state?.today {
                InsightShotEditor(today: insightDay.date(from: day) ?? Date()) { input in
                    let _: Ack = try await store.api.confirmedSave("/api/shots", input, kind: "shot", id: input.requestId)
                    adding = false
                    let detail = [input.kind, input.dose, dayLabel(input.date)].filter { !$0.isEmpty }.joined(separator: " · ")
                    await updateShots("Shot saved. " + detail)
                }
            }
        }
        .alert(item: $removal) { shot in
            Alert(title: Text("Remove shot?"), message: Text("\(shot.label) · \(dayLabel(shot.date))" + removalNote(shot.note)),
                  primaryButton: .destructive(Text("Remove")) { Task { await remove(shot) } },
                  secondaryButton: .cancel())
        }
    }

    @ViewBuilder private func composition(_ state: InsightState) -> some View {
        if let error = state.bodyError { Text(error).font(.callout).foregroundStyle(.orange) }
        if let readings = state.body {
            if let errors = readings.errors, !errors.isEmpty {
                Text(errors.joined(separator: "\n")).font(.footnote).foregroundStyle(.orange)
            }
            if readings.weight != nil || readings.bodyfat != nil || readings.muscle != nil {
                Label("Body composition", systemImage: "scalemass").font(.title3.bold())
                LazyVGrid(columns: [.init(.adaptive(minimum: metricWidth), spacing: 12, alignment: .top)], spacing: 12) {
                    if let weight = readings.weight { measurement("Weight", weight) }
                    if let fat = readings.bodyfat { measurement("Body fat", fat) }
                    if let muscle = readings.muscle { measurement("Muscle mass", muscle) }
                }
            }
            if let at = readings.at {
                let date = Date(timeIntervalSince1970: at / 1000)
                Text("Home Assistant · \(date.formatted(date: .abbreviated, time: .shortened))")
                    .font(.caption).foregroundStyle(Color.muted)
            }
        }
    }

    private func measurement(_ title: String, _ metric: InsightState.Sensor) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.subheadline).foregroundStyle(Color.muted)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(number(metric.value)).font(.title.bold().monospacedDigit())
                if let unit = metric.unit { Text(unit).foregroundStyle(Color.muted).font(.caption) }
            }
            if let d = metric.d7 { Text("\(signed(d)) over 7 days").font(.caption) }
            if let d = metric.d30 { Text("\(signed(d)) over 30 days").font(.caption) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .trainingCard()
        .accessibilityElement(children: .combine)
    }

    private var strengthView: some View {
        VStack(alignment: .leading, spacing: 14) {
            Label("Tonal strength score", systemImage: "dumbbell.fill").font(.headline)
            if let strength, [strength.overall, strength.upper, strength.lower, strength.core].contains(where: { $0 != nil }) {
                let count = typeSize.isAccessibilitySize ? 1 : 2
                LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: count), spacing: 12) {
                    score("Overall", strength.overall)
                    score("Upper", strength.upper)
                    score("Lower", strength.lower)
                    score("Core", strength.core)
                }
            } else if strengthChecked {
                Text("No score available. Pull down to retry.").font(.subheadline).foregroundStyle(Color.muted)
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .trainingCard()
    }

    @ViewBuilder private func score(_ title: String, _ value: Double?) -> some View {
        if let value {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.caption).foregroundStyle(Color.muted)
                Text(number(value)).font(.title2.bold().monospacedDigit())
                    .foregroundStyle(title == "Overall" ? Color.lime : Color.primary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        }
    }

    private func shotLog(_ log: InsightState) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            TrainingLine {
                Label("Shot log", systemImage: "syringe").font(.headline)
            } trailing: {
                Button { adding = true } label: { Label("Add shot", systemImage: "plus") }
                    .buttonStyle(.bordered).tint(Color.lime)
                    .disabled(deleting || store.busy || store.hasPendingEdits)
            }
            if let shotConfirmation {
                Label(shotConfirmation, systemImage: "checkmark.circle.fill")
                    .foregroundStyle(Color.lime).font(.callout)
                if !store.offline {
                    Button("Refresh list") { Task { await load() } }
                        .frame(minHeight: 44).disabled(deleting)
                }
            } else if log.shots.isEmpty && log.lastAddedShot == nil {
                Text("No shots logged.").font(.callout).foregroundStyle(Color.muted)
            }
            if store.hasPendingEdits {
                Text("Sync your active workout before changing this log.").font(.caption).foregroundStyle(Color.muted)
            }
            if let latest = log.lastAddedShot, !log.shots.contains(where: { $0.id == latest.id }) {
                Text("Last added · Earlier date").font(.caption).foregroundStyle(Color.muted)
                shotRow(latest)
            }
            ForEach(log.shots) { entry in
                Divider()
                shotRow(entry)
            }
            if log.shotsNext != nil {
                Button(loadingShots ? "Loading…" : "Show earlier shots") {
                    Task { await loadEarlierShots() }
                }
                .buttonStyle(.bordered).tint(Color.lime)
                .disabled(loadingShots || deleting)
            }
        }
        .trainingCard()
    }

    private func loadEarlierShots() async {
        guard !loadingShots, let before = state?.shotsNext else { return }
        let current = loadID
        loadingShots = true
        defer { loadingShots = false }
        do {
            let page: EarlierShots = try await store.api.get("/api/shots?before=" + before)
            guard current == loadID, store.paired, !Task.isCancelled, var updated = state,
                  updated.shotsNext == before else { return }
            let known = Set(updated.shots.map(\.id))
            updated.shots += page.shots.filter { !known.contains($0.id) }
            updated.shotsNext = page.next
            state = updated
        } catch {
            if current == loadID, store.paired, !Task.isCancelled { store.report(error) }
        }
    }

    private func shotRow(_ entry: InsightShot) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                Text(entry.label)
                    .font(.body.weight(.semibold))
                Text(dayLabel(entry.date)).font(.caption).foregroundStyle(Color.muted)
                if let note = entry.note { Text(note).font(.footnote) }
            }
            Spacer()
            Button(role: .destructive) { removal = entry } label: {
                Image(systemName: "trash").frame(width: 44, height: 44)
            }
            .accessibilityLabel(entry.removalLabel)
            .disabled(deleting || store.busy || store.hasPendingEdits)
        }
    }

    private func load(forceStrength: Bool = false) async {
        let id = UUID()
        loadID = id
        do {
            let latest: InsightState = try await store.api.get("/api/state")
            guard loadID == id, store.paired, !Task.isCancelled else { return }
            let changed = latest.tonal.status?.at != state?.tonal.status?.at || state?.tonal.configured != true
            state = latest
            shotConfirmation = nil
            failed = false
            guard latest.tonal.configured else {
                strength = nil
                strengthChecked = false
                return
            }
            // A new draft on another device should not cause another Tonal API call.
            if forceStrength || changed || !strengthChecked {
                strengthChecked = false
                let result: InsightStrength = try await store.api.get("/api/tonal/strength")
                guard loadID == id, store.paired, !Task.isCancelled else { return }
                strength = result
                strengthChecked = true
            }
        } catch {
            guard loadID == id, store.paired, !Task.isCancelled else { return }
            failed = true
            if forceStrength || !strengthChecked {
                strength = nil
                strengthChecked = true
            }
            // A failed list read must not make a confirmed edit look rejected.
            if shotConfirmation == nil || (error as? LockAPIError)?.status == 401 {
                store.report(error)
            }
        }
    }

    private func refreshReadings() async {
        guard !refreshing, store.paired else { return }
        refreshing = true
        defer { refreshing = false }
        if state?.ha.configured == true {
            do {
                let _: Ack = try await store.api.post("/api/ha/refresh", InsightRequest())
                await store.refresh()
            } catch {
                if !Task.isCancelled { store.report(error) }
            }
        }
        await load(forceStrength: true)
    }

    private func updateShots(_ confirmation: String) async {
        // Discard any in-flight read that predates the acknowledged edit.
        loadID = UUID()
        shotConfirmation = confirmation
        let previous = store.changeID
        await store.refresh()
        if previous == store.changeID { await load() }
    }

    private func remove(_ shot: InsightShot) async {
        guard !deleting, !store.busy, !store.hasPendingEdits else { return }
        deleting = true
        defer { deleting = false }
        do {
            let _: Ack = try await store.api.post("/api/shots/delete", InsightRemoval(id: shot.id))
            state?.shots.removeAll { $0.id == shot.id }
            if state?.lastAddedShot?.id == shot.id { state?.lastAddedShot = nil }
            await updateShots("Shot removed.")
        } catch { store.report(error) }
    }
}

private struct InsightShotEditor: View {
    @EnvironmentObject var store: TrainingStore
    @Environment(\.dismiss) private var dismiss
    let today: Date
    let save: (InsightShotInput) async throws -> Void
    @State private var date: Date
    @State private var kind = "GLP-1"
    @State private var dose = ""
    @State private var saving = false
    @State private var issue: String?
    @State private var requestId = UUID()

    init(today: Date, save: @escaping (InsightShotInput) async throws -> Void) {
        self.today = today
        self.save = save
        _date = State(initialValue: today)
    }

    var body: some View {
        // A centered iPad form moves Cancel when the keyboard appears.
        if #available(iOS 18, *), UIDevice.current.userInterfaceIdiom == .pad {
            editor.presentationSizing(.page)
        } else {
            editor
        }
    }

    private var editor: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Picker("Type", selection: $kind) {
                        Text("GLP-1").tag("GLP-1")
                        Text("TRT").tag("TRT")
                    }.pickerStyle(.segmented)
                    TextField("Dose, e.g. 2.5 mg", text: $dose)
                        .textFieldStyle(.roundedBorder).autocorrectionDisabled()
                        .onChange(of: dose) { _, value in dose = String(value.prefix(60)) }
                    DatePicker("Date", selection: $date, in: ...today, displayedComponents: .date)
                    if let issue { Text(issue).foregroundStyle(.orange) }
                    Button { Task { await submit() } } label: {
                        if saving { ProgressView().frame(maxWidth: .infinity) }
                        else { Text("Add shot").font(.headline).frame(maxWidth: .infinity) }
                    }
                    .buttonStyle(LimeButton()).disabled(store.busy || store.hasPendingEdits)
                }
                .frame(maxWidth: 560).padding(18).frame(maxWidth: .infinity)
            }
            .background(Color.ink)
            .navigationTitle("New shot")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
            .disabled(saving)
        }
        .interactiveDismissDisabled(saving)
    }

    private func submit() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        issue = nil
        do {
            try await save(.init(kind: kind, dose: dose.trimmingCharacters(in: .whitespacesAndNewlines),
                                 date: insightDay.string(from: date), requestId: requestId))
        } catch let error as LockAPIError where error.status == 401 {
            store.report(error)
        } catch {
            issue = error.localizedDescription
        }
    }
}

import SwiftUI
import FoundationModels

// The model summarizes facts already computed on Unraid. It never selects
// load, resistance, exercises, or effort. No fallback to a remote model.
private struct LocalRecap: View {
    let facts: String
    @State private var prose: String?
    @State private var failed = false

    var body: some View {
        Group {
            if #available(iOS 26, *), SystemLanguageModel.default.availability == .available {
                VStack(alignment: .leading, spacing: 8) {
                    Label("On-device summary", systemImage: "sparkles").kicker()
                    if let prose { Text(prose).font(.subheadline).fixedSize(horizontal: false, vertical: true) }
                    else if failed { Text("Summary unavailable. See the recorded figures here.").font(.footnote).foregroundStyle(Color.muted) }
                    else { ProgressView("Summarizing…").font(.footnote) }
                }
                .task(id: facts) {
                    prose = nil
                    failed = false
                    do {
                        let model = LanguageModelSession(model: SystemLanguageModel.default, instructions: """
                        Summarize only the supplied workout log in two short English sentences, in second person.
                        Explain the training pattern and the stated reason for the plan. Omit numbers.
                        No new advice, diagnoses, inferred causes or predictions. No headings or markdown.
                        """)
                        let result = try await model.respond(to: facts).content.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !Task.isCancelled else { return }
                        if result.isEmpty || result.count > 480 || result.contains(where: \.isNumber) { failed = true }
                        else { prose = result }
                    } catch { if !Task.isCancelled { failed = true } }
                }
            }
        }
    }
}

private struct ZoneChart: View {
    let values: [Int]
    let days: Int
    var body: some View {
        if days > 0 && values.count == 5 {
            VStack(alignment: .leading, spacing: 10) {
                Text("Heart rate zones · \(days) \(days == 1 ? "day" : "days") shared").kicker()
                HStack(alignment: .bottom, spacing: 8) {
                    ForEach(0..<5, id: \.self) { i in
                        VStack(spacing: 5) {
                            Text("\(values[i])m").font(.caption.monospacedDigit()).minimumScaleFactor(0.65).lineLimit(1)
                            RoundedRectangle(cornerRadius: 4).fill(Color.lime.opacity(0.36 + Double(i) * 0.16))
                                .frame(height: max(2, 54 * CGFloat(values[i]) / CGFloat(max(1, values.max() ?? 1))))
                            Text("Z\(i+1)").kicker()
                        }
                        .frame(maxWidth: .infinity)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("Zone \(i+1), \(values[i]) minutes")
                    }
                }
            }
        }
    }
}

struct LoadReview: View {
    let recovery: Dashboard.Recovery
    var body: some View {
        if let load = recovery.load {
            VStack(alignment: .leading, spacing: 12) {
                Label("Training load", systemImage: "chart.bar.fill").font(.headline)
                Text("Last 7 days").kicker()
                Text("\(Int(load.volumeLb).formatted()) lb lifted").font(.title2.bold().monospacedDigit())
                if load.previousVolumeLb > 0 {
                    Text("\(Int(load.previousVolumeLb).formatted()) lb in the previous 7 days").font(.footnote).foregroundStyle(Color.muted)
                }
                if !load.muscles.isEmpty {
                    Text(load.muscles.joined(separator: " · ")).font(.subheadline).foregroundStyle(Color.lime)
                }
                if let hrv = recovery.hrv {
                    Divider()
                    Text("Oura HRV   \(hrv.weightText) ms").font(.subheadline.bold())
                    if let metric = recovery.baseline?.hrv, metric.usable == true,
                       let median = metric.median, let n = metric.n {
                        Text("Median \(median.weightText) ms over \(n) prior nights").font(.footnote).foregroundStyle(Color.muted)
                    }
                }
                ZoneChart(values: load.zoneMinutes, days: load.daysWithZones)
                ForEach(load.reasons, id: \.self) { Text($0).font(.subheadline) }
                Text("Training suggestions are estimates based on recorded sessions and available recovery data.")
                    .font(.footnote).foregroundStyle(Color.muted)
            }.trainingCard()
        }
    }
}

struct WeeklyCoach: View {
    let week: Dashboard.Coach
    @State private var expanded: Bool

    init(week: Dashboard.Coach, expand: Bool = false) {
        self.week = week
        _expanded = State(initialValue: week.sunday || expand)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Button {
                withAnimation(.snappy) { expanded.toggle() }
            } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 6) {
                        Label("Weekly review", systemImage: "calendar.badge.checkmark").font(.headline)
                        Text("\(week.start) – \(week.end)").font(.caption.monospacedDigit()).foregroundStyle(Color.muted)
                        Text("\(week.sessions) \(week.sessions == 1 ? "session" : "sessions")  ·  \(week.minutes) min  ·  \(Int(week.volumeLb).formatted()) lb")
                            .font(.subheadline.weight(.semibold)).foregroundStyle(Color.lime)
                    }
                    Spacer()
                    Image(systemName: expanded ? "chevron.up" : "chevron.down").foregroundStyle(Color.lime)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityValue(expanded ? "Expanded" : "Collapsed")
            if expanded {
                Divider()
                if week.sessions > 0 {
                    LocalRecap(facts: (["Week of \(week.start). \(week.lifts) lifts and \(week.aero) Aero sessions."] +
                        week.highlights + ["Next plan. " + week.next]).joined(separator: "\n"))
                }
                ForEach(week.highlights, id: \.self) { fact in
                    Text(fact).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                }
                ZoneChart(values: week.zoneMinutes, days: week.daysWithZones)
                Divider()
                Text("Next week").kicker()
                Text(week.next).font(.subheadline.weight(.semibold))
            }
        }.trainingCard()
    }
}

struct PlanReason: View {
    let recovery: Dashboard.Recovery
    let workout: Workout
    let suggestedMinutes: Int
    @State private var showing = false

    private var reason: String {
        if workout.effort != workout.autoEffort {
            let suggestion = workout.autoEffort == "push" ? "push" : workout.autoEffort == "easy" ? "easy" : "regular"
            return "You changed the suggested \(suggestion) effort."
        }
        return workout.effortWhy ?? recovery.reason
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            TrainingLine {
                Label(workout.effortLabel ?? (workout.kind == "AERO" ? "Aero day" :
                    workout.effort == "easy" ? "Easy day" : "Working day"),
                      systemImage: "gauge.with.dots.needle.50percent").font(.headline)
            } trailing: {
                Text("\(workout.minutes) min").kicker()
            }
            Text(reason).font(.subheadline.weight(.medium)).fixedSize(horizontal: false, vertical: true)
            if let how = workout.effortHow {
                Text(how).font(.subheadline).foregroundStyle(Color.muted).fixedSize(horizontal: false, vertical: true)
            }
            if let readiness = recovery.readiness {
                Label("Oura readiness  \(readiness.weightText)/100", systemImage: "moon.stars.fill")
                    .font(.subheadline.bold()).foregroundStyle(Color.lime)
            }
            DisclosureGroup("Why this plan?", isExpanded: $showing) {
                VStack(alignment: .leading, spacing: 12) {
                    if showing {
                        recoveryDetails
                        Divider()
                        Text("Exercise choices").kicker()
                        Text(workout.why).font(.subheadline)
                        LocalRecap(facts: [recovery.reason, workout.effortLabel ?? workout.kind,
                                           reason, workout.why, workout.effortHow ?? ""].joined(separator: "\n"))
                    }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 8)
            }.font(.subheadline.weight(.medium))
        }.trainingCard()
    }

    private var recoveryDetails: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Recovery").kicker()
            Text("Suggested duration  \(suggestedMinutes) min").font(.subheadline.bold())
            if !reason.localizedCaseInsensitiveContains(recovery.reason) {
                Text(recovery.reason).font(.subheadline).foregroundStyle(Color.muted)
            }
            if recovery.source == "oura" {
                metric("Oura readiness", recovery.readiness, "/100", recovery.baseline?.readiness)
                metric("Oura sleep score", recovery.oura, "/100", recovery.baseline?.sleep)
                metric("Oura sleep duration", recovery.hours, " h", recovery.baseline?.ourahours)
            } else if recovery.source == "withings" {
                metric("Withings sleep score", recovery.withings, "/100")
                metric("Withings sleep duration", recovery.bedHours, " h")
            }
            metric("Oura HRV", recovery.hrv, " ms", recovery.baseline?.hrv)
            if recovery.hrvDip == true && recovery.highLoad != true {
                Text("The two-night HRV dip alone didn’t change the plan.").font(.footnote).foregroundStyle(Color.muted)
            }
            if let load = recovery.load {
                Divider()
                Text("Training load · 7 days").kicker()
                if load.volumeLb > 0 {
                    metric("Volume lifted", load.volumeLb, " lb")
                }
                if load.daysWithZones > 0 && load.zoneMinutes.count == 5 {
                    metric("Zones 4–5", Double(load.zoneMinutes[3] + load.zoneMinutes[4]), " min")
                }
                if recovery.highLoad != true && !load.reasons.isEmpty {
                    ForEach(load.reasons, id: \.self) { Text($0).font(.subheadline) }
                    Text("This alone didn’t shorten the suggested session.").font(.footnote).foregroundStyle(Color.muted)
                } else if load.reasons.isEmpty {
                    Text(load.volumeLb == 0 && load.daysWithZones == 0 ?
                         "No measured lifting volume or heart rate zones." : "No load adjustment this week.")
                        .font(.footnote).foregroundStyle(Color.muted)
                }
            }
        }
    }

    @ViewBuilder private func metric(_ title: String, _ value: Double?, _ unit: String,
                                     _ baseline: Dashboard.Recovery.Baseline.Metric? = nil) -> some View {
        if let value {
            VStack(alignment: .leading, spacing: 4) {
                TrainingLine {
                    Text(title).font(.subheadline)
                } trailing: {
                    Text(value.formatted(.number.precision(.fractionLength(0...1))) + unit)
                        .font(.subheadline.monospacedDigit().bold()).foregroundStyle(Color.lime)
                }
                if let baseline, baseline.usable == true, let median = baseline.median, let nights = baseline.n {
                    Text("Median \(median.formatted(.number.precision(.fractionLength(0...1))))\(unit) over \(nights) prior nights")
                        .font(.caption).foregroundStyle(Color.muted)
                }
            }
        }
    }
}

import SwiftUI
import FoundationModels

// Keep the summary tied to the current log. The model ranks facts locally,
// never writes the displayed text, and has no effect on the prescription.
private struct LocalRecap: View {
    let choices: RecapChoices
    @State private var response: (choices: RecapChoices, text: String?)?

    var body: some View {
        Group {
            if #available(iOS 26, *), !choices.options.isEmpty,
               SystemLanguageModel.default.availability == .available {
                VStack(alignment: .leading, spacing: 8) {
                    Label("On-device summary", systemImage: "sparkles").kicker()
                    if let response, response.choices == choices {
                        if let text = response.text {
                            Text(text).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                        } else {
                            Text("Summary unavailable. See the recorded figures here.").font(.footnote).foregroundStyle(Color.muted)
                        }
                    } else { ProgressView("Summarizing…").font(.footnote) }
                }
                .task(id: choices) {
                    if choices.options.count == 1 {
                        response = (choices, choices.summary(for: "A"))
                        return
                    }
                    do {
                        let model = LanguageModelSession(model: SystemLanguageModel.default, instructions: """
                        Pick the single most informative supporting fact for the workout summary.
                        Return just its capital letter. Do not write a sentence, punctuation or an explanation.
                        """)
                        let result = try await model.respond(to: choices.prompt)
                        guard !Task.isCancelled else { return }
                        response = (choices, choices.summary(for: result.content))
                    } catch { if !Task.isCancelled { response = (choices, nil) } }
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
    private let standalone: Bool
    @State private var expanded: Bool

    init(week: Dashboard.Coach, standalone: Bool = false) {
        self.week = week
        self.standalone = standalone
        _expanded = State(initialValue: week.sunday)
    }

    private var summary: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !standalone {
                Label("Weekly review", systemImage: "calendar.badge.checkmark").font(.headline)
            }
            Text("\(week.start) – \(week.end)").font(.caption.monospacedDigit()).foregroundStyle(Color.muted)
            Text("\(week.sessions) \(week.sessions == 1 ? "session" : "sessions")  ·  \(week.durationSummary)  ·  \(Int(week.volumeLb).formatted()) lb")
                .font(.subheadline.weight(.semibold)).foregroundStyle(Color.lime)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if standalone {
                summary
            } else {
                Button {
                    withAnimation(.snappy) { expanded.toggle() }
                } label: {
                    HStack {
                        summary
                        Spacer()
                        Image(systemName: expanded ? "chevron.up" : "chevron.down").foregroundStyle(Color.lime)
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityValue(expanded ? "Expanded" : "Collapsed")
            }
            if standalone || expanded {
                Divider()
                if week.sessions > 0 {
                    LocalRecap(choices: RecapChoices(week: week))
                }
                ForEach(week.highlights, id: \.self) { fact in
                    Text(fact).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                }
                ZoneChart(values: week.zoneMinutes, days: week.daysWithZones)
                Divider()
                Text(week.sunday ? "Next week" : "This week").kicker()
                Text(week.next).font(.subheadline.weight(.semibold))
            }
        }.trainingCard()
    }
}

extension Workout {
    func effortReason(_ recovery: Dashboard.Recovery) -> String {
        if effort != autoEffort {
            let suggestion = autoEffort == "push" ? "push" : autoEffort == "easy" ? "easy" : "regular"
            return "You changed the suggested \(suggestion) effort."
        }
        return effortWhy ?? recovery.reason
    }
}

struct PlanReason: View {
    let recovery: Dashboard.Recovery
    let workout: Workout
    let suggestedMinutes: Int
    @State private var showing = false

    var body: some View {
        DisclosureGroup(isExpanded: $showing) {
            VStack(alignment: .leading, spacing: 12) {
                if showing {
                    if let how = workout.effortHow {
                        Text(how).font(.subheadline).foregroundStyle(Color.muted)
                    }
                    recoveryDetails
                    Divider()
                    Text("Exercise choices").kicker()
                    Text(workout.why).font(.subheadline)
                    LocalRecap(choices: RecapChoices(workout: workout, recovery: recovery))
                }
            }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 8)
        } label: {
            VStack(alignment: .leading, spacing: 5) {
                Text("Why this plan?").font(.headline)
                if let readiness = recovery.readiness {
                    Label("Oura readiness  \(readiness.weightText)/100", systemImage: "moon.stars.fill")
                        .font(.subheadline).foregroundStyle(Color.muted)
                }
            }
        }.trainingCard()
    }

    private var recoveryDetails: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Recovery").kicker()
            Text("Suggested duration  \(suggestedMinutes) min").font(.subheadline.bold())
            if !workout.effortReason(recovery).localizedCaseInsensitiveContains(recovery.reason) {
                Text(recovery.reason).font(.subheadline).foregroundStyle(Color.muted)
            }
            if recovery.source == "oura" {
                metric("Oura readiness", recovery.readiness, .number("/100"), recovery.baseline?.readiness)
                metric("Oura sleep score", recovery.oura, .number("/100"), recovery.baseline?.sleep)
                metric("Oura sleep duration", recovery.hours, .sleep, recovery.baseline?.ourahours)
            } else if recovery.source == "withings" {
                metric("Withings sleep score", recovery.withings, .number("/100"))
                metric("Withings sleep duration", recovery.bedHours, .sleep)
            }
            metric("Oura HRV", recovery.hrv, .number(" ms"), recovery.baseline?.hrv)
            if recovery.hrvDip == true && recovery.highLoad != true {
                Text("The two-night HRV dip alone didn’t change the plan.").font(.footnote).foregroundStyle(Color.muted)
            }
            if let load = recovery.load {
                Divider()
                Text("Training load · 7 days").kicker()
                if load.volumeLb > 0 {
                    metric("Volume lifted", load.volumeLb, .number(" lb"))
                }
                if load.daysWithZones > 0 && load.zoneMinutes.count == 5 {
                    metric("Zones 4–5", Double(load.zoneMinutes[3] + load.zoneMinutes[4]), .number(" min"))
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

    @ViewBuilder private func metric(_ title: String, _ value: Double?, _ format: RecoveryFormat,
                                     _ baseline: Dashboard.Recovery.Baseline.Metric? = nil) -> some View {
        if let value {
            VStack(alignment: .leading, spacing: 4) {
                TrainingLine {
                    Text(title).font(.subheadline)
                } trailing: {
                    Text(format.text(value))
                        .font(.subheadline.monospacedDigit().bold()).foregroundStyle(Color.lime)
                }
                if let baseline, baseline.usable == true, let median = baseline.median, let nights = baseline.n {
                    Text("Median \(format.text(median)) over \(nights) prior nights")
                        .font(.caption).foregroundStyle(Color.muted)
                }
            }
        }
    }
}

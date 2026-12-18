import SwiftUI

// Keep presentations, selections and draft data on the owning screen. Only
// the scroll containers change when a window narrows or the display folds.
struct TrainingPanes<Primary: View, Secondary: View>: View {
    @Environment(\.horizontalSizeClass) private var widthClass
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var minimumPaneWidth: CGFloat = 278
    var spacing: CGFloat = 14
    var footer: AnyView? = nil
    @ViewBuilder var primary: (Bool) -> Primary
    @ViewBuilder var secondary: (Bool) -> Secondary

    var body: some View {
        GeometryReader { proxy in
            if #available(iOS 27.1, *), widthClass == .regular,
               proxy.reservedRegions(kind: .division).contains(where: { $0.isActive }) {
                // The system sizes each side independently around the active fold,
                // including a horizontal fold and asymmetric system controls.
                ArrangementView {
                    pane { primary(true) }
                } secondary: {
                    pane(withFooter: true) { secondary(true) }
                }
                .arrangementViewStyle(.split)
            } else if widthClass == .regular, !typeSize.isAccessibilitySize,
                      proxy.size.width >= minimumPaneWidth * 2 {
                HStack(alignment: .top, spacing: 0) {
                    pane { primary(true) }
                    pane(withFooter: true) { secondary(true) }
                }
            } else {
                pane(withFooter: true) {
                    VStack(alignment: .leading, spacing: spacing) {
                        primary(false)
                        secondary(false)
                    }
                }
            }
        }
    }

    private func pane<Content: View>(withFooter: Bool = false, @ViewBuilder _ content: () -> Content) -> some View {
        ScrollView {
            content()
                .frame(maxWidth: 560, alignment: .leading)
                .padding(.horizontal, 16).padding(.vertical, 18)
                .frame(maxWidth: .infinity)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if withFooter, let footer { footer }
        }
    }
}

// For small, stateless rows whose action labels should stay readable at any size.
struct TrainingLine<Leading: View, Trailing: View>: View {
    @ViewBuilder var leading: () -> Leading
    @ViewBuilder var trailing: () -> Trailing

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                leading().fixedSize(horizontal: true, vertical: false)
                Spacer(minLength: 0)
                trailing().fixedSize(horizontal: true, vertical: false)
            }
            VStack(alignment: .leading, spacing: 8) {
                leading()
                trailing()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

struct TodayScreen: View {
    @EnvironmentObject var store: TrainingStore
    @State private var training = false
    @State private var previewID: String?
    @State private var review: Plan?
    @State private var replacement: Plan?
    @State private var changing = false
    @ScaledMetric(relativeTo: .headline) private var weekWidth: CGFloat = 204

    var body: some View {
        Group {
            if let workout = store.workout {
                TrainingPanes(spacing: 22) { _ in
                    briefing(workout)
                } secondary: { _ in
                    details(workout)
                }
                .disabled(store.busy || store.conflict)
            } else {
                ScrollView {
                    if store.offline || store.loadFailed || store.warning != nil {
                        ContentUnavailableView {
                            Label("Workout unavailable", systemImage: "wifi.slash")
                        } description: {
                            Text("Reconnect to load today’s plan.")
                        } actions: {
                            Button("Try again") { Task { await store.activate() } }
                        }.padding(.top, 60)
                    } else {
                        ProgressView("Loading today’s workout…").padding(.top, 110).frame(maxWidth: .infinity)
                    }
                }
            }
        }
        .background(Color.ink)
        .refreshable { await store.poll(force: true) }
        .toolbar(.hidden, for: .navigationBar)
        .fullScreenCover(isPresented: $training) {
            SessionScreen()
                .onChange(of: store.resumeWorkout, initial: true) { _, requested in
                    // A second activity tap while training must not reopen the
                    // workout after this cover is dismissed.
                    if requested { store.resumeWorkout = false }
                }
        }
        .sheet(item: $review, onDismiss: resumeIfRequested) { plan in TonalReview(plan: plan) }
        .onChange(of: store.resumeWorkout, initial: true) { _, _ in resumeIfRequested() }
        .onChange(of: store.workout != nil) { _, _ in resumeIfRequested() }
        .onChange(of: changing) { _, _ in resumeIfRequested() }
        .confirmationDialog("Replace the current workout on all devices?", isPresented: $changing, titleVisibility: .visible) {
            Button("Replace workout", role: .destructive) {
                if let plan = replacement { Task { await store.change(to: plan) } }
            }
            Button("Keep workout", role: .cancel) {}
        } message: { Text("All numbers and checked sets in this draft will be cleared.") }
    }

    private func resumeIfRequested() {
        guard store.resumeWorkout else { return }
        guard store.workout != nil else { return } // Wait for cold-launch restoration.
        guard !training, store.tracking else { store.resumeWorkout = false; return }
        if review != nil { review = nil; return }
        if changing { changing = false; return }
        training = true
        store.resumeWorkout = false
    }

    private func start(_ index: Int) {
        guard !training, !store.busy, !store.conflict else { return }
        store.startTracking(index)
        guard store.tracking else { return }
        store.result = nil
        previewID = nil
        training = true
    }

    private func choose(_ plan: Plan) {
        guard store.workout?.plan != plan else { return }
        if store.live?.started == true {
            replacement = plan
            changing = true
        } else { Task { await store.change(to: plan) } }
    }

    private func briefing(_ workout: Workout) -> some View {
        VStack(alignment: .leading, spacing: 20) {
            TrainingLine {
                Wordmark()
            } trailing: {
                HStack(spacing: 6) {
                    Circle().fill(store.offline ? Color.orange : .lime).frame(width: 6, height: 6)
                    Text(store.syncText).kicker()
                }.accessibilityElement(children: .combine)
            }
            if let state = store.dashboard {
                ViewThatFits(in: .horizontal) {
                    WeekStrip(day: state.today, week: state.week).frame(minWidth: weekWidth)
                    ScrollView(.horizontal) {
                        WeekStrip(day: state.today, week: state.week).frame(width: weekWidth)
                    }
                }
            }
            if store.result != nil {
                Label("Workout saved to History", systemImage: "checkmark.circle.fill")
                    .font(.callout.weight(.medium)).foregroundStyle(Color.lime)
            }
            VStack(alignment: .leading, spacing: 8) {
                if store.dashboard?.doneToday == true { Text("Up next").kicker() }
                Text(workout.title).font(.system(.largeTitle, design: .default, weight: .bold))
                    .tracking(-1.2).fixedSize(horizontal: false, vertical: true)
                Text("~\(workout.est) min  ·  \(workout.exercises.count) exercises  ·  \(workout.isBodyweight ? "Bodyweight" : workout.benchSetups == 0 ? "No bench" : "\(workout.benchSetups) bench setup\(workout.benchSetups == 1 ? "" : "s")")")
                    .kicker().fixedSize(horizontal: false, vertical: true)
            }
            if workout.isBodyweight {
                VStack(alignment: .leading, spacing: 8) {
                    Label("No equipment needed", systemImage: "figure.strengthtraining.functional")
                        .font(.headline).foregroundStyle(Color.lime)
                    Text("\(workout.count) sets · \(workout.blocks.count) blocks").kicker()
                    Text(workout.exercises.map(\.displayName).joined(separator: " · ")).font(.subheadline)
                }.trainingCard()
            } else if workout.kind == "LIFT" {
                MuscleMap(workout: workout)
            } else {
                IntervalSummary(workout: workout)
            }
            controls(workout)
        }
    }

    private func controls(_ workout: Workout) -> some View {
        let kind = workout.kind
        let aero = kind == "AERO"
        let easy = workout.effort == "easy"
        let started = store.live?.started == true || store.tracking
        return VStack(spacing: 13) {
            TrainingLine {
                Text("Duration").kicker()
            } trailing: {
                HStack(spacing: 3) {
                    ForEach(store.dashboard?.minutes ?? [20, 45, 60], id: \.self) { value in
                        let active = workout.minutes == value
                        Button {
                            choose(Plan(kind: kind, minutes: value, effort: workout.effort))
                        } label: {
                            Text("\(value)").font(.system(.body, design: .monospaced, weight: .bold))
                                .frame(minWidth: 44, minHeight: 44)
                                .foregroundStyle(active ? Color.ink : .muted)
                                .background(active ? Color.lime : .clear, in: RoundedRectangle(cornerRadius: 9))
                        }.accessibilityLabel("\(value) minutes").accessibilityAddTraits(active ? .isSelected : [])
                    }
                }.padding(3).background(Color.ink, in: RoundedRectangle(cornerRadius: 12))
                .disabled(store.hasPendingEdits)
            }
            Divider()
            TrainingLine {
                Button {
                    choose(Plan(kind: kind, minutes: workout.minutes,
                                effort: easy ? (workout.autoEffort == "push" ? "push" : "normal") : "easy"))
                } label: {
                    Label("Easy day", systemImage: easy ? "checkmark.square.fill" : "square")
                        .foregroundStyle(easy ? Color.lime : .muted).frame(minHeight: 44)
                }.accessibilityValue(easy ? "On" : "Off")
            } trailing: {
                if !workout.isBodyweight {
                    Button {
                        Task { await switchKind(workout) }
                    } label: {
                        Label(aero ? "Lift" : "Aero", systemImage: "arrow.left.arrow.right")
                            .font(.subheadline.weight(.medium)).foregroundStyle(.white)
                            .padding(.horizontal, 12).frame(minHeight: 44)
                            .background(Color.rule, in: Capsule())
                    }
                }
            }
            .disabled(store.hasPendingEdits)
            Button {
                let index = workout.blocks.firstIndex { block in
                    block.items.contains { item in store.live?.rows(for: item).contains { !$0.done } ?? true }
                } ?? 0
                start(store.tracking ? store.activeBlock : index)
            } label: {
                HStack { Text(started ? "Resume workout" : "Start workout"); Image(systemName: "arrow.right") }
            }.buttonStyle(LimeButton())
            if let startedAt = store.workoutStartedAt {
                TrainingLine {
                    Label {
                        Text(startedAt, style: .timer).monospacedDigit()
                    } icon: { Image(systemName: "timer") }
                    .accessibilityLabel("Workout time")
                } trailing: {
                    Button("Stop timer") { store.finishTracking() }
                        .frame(minHeight: 44)
                        .accessibilityHint("Keeps your draft without logging a workout.")
                }
            }
            if store.tonalConfigured && !workout.isBodyweight {
                Button {
                    review = workout.plan
                } label: {
                    Label("Send to Tonal", systemImage: "arrow.up.forward.square")
                        .font(.headline).frame(maxWidth: .infinity, minHeight: 44)
                }.disabled(store.hasPendingEdits || store.offline)
            }
        }.trainingCard()
    }

    private func switchKind(_ workout: Workout) async {
        let kind = workout.kind == "AERO" ? "LIFT" : "AERO"
        do {
            let suggestion: Workout = try await store.api.get("/api/session?kind=\(kind)&minutes=\(workout.minutes)")
            guard store.workout?.plan == workout.plan else { return }
            choose(suggestion.plan)
        } catch { store.report(error) }
    }

    private func details(_ workout: Workout) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            if let state = store.dashboard {
                PlanReason(recovery: state.recovery, workout: workout, suggestedMinutes: state.next.minutes)
                TrainingProfileCard()
                if let coach = state.coach { WeeklyCoach(week: coach).id(coach.end) }
                ForEach(state.nudges, id: \.from) { nudge in
                    VStack(alignment: .leading, spacing: 10) {
                        Text(nudge.text)
                        TrainingLine {
                            Button("Keep it") { answer(nudge, false) }.frame(minHeight: 44)
                        } trailing: {
                            Button("Change rotation") { answer(nudge, true) }.frame(minHeight: 44)
                        }.font(.subheadline.bold())
                    }.trainingCard()
                }
            }
            TrainingLine {
                Text("Workout")
            } trailing: {
                Text("\(workout.blocks.count) blocks")
            }.kicker()
            VStack(spacing: 0) {
                ForEach(Array(workout.blocks.enumerated()), id: \.element.id) { index, block in
                    Divider()
                    let expanded = previewID == block.id
                    Button {
                        previewID = expanded ? nil : block.id
                    } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Text(String(format: "%02d", index + 1)).font(.system(.caption, design: .monospaced))
                                .foregroundStyle(Color.muted)
                            VStack(alignment: .leading, spacing: 5) {
                                Text(block.items.map(\.displayName).joined(separator: " + ")).font(.headline)
                                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                                Text(block.isPair ? "Alternate sets · \(block.items.first?.rest ?? 0)s after each pair" : block.items.first?.prescription ?? "")
                                    .font(.subheadline.monospacedDigit()).foregroundStyle(Color.muted)
                            }
                            Spacer(minLength: 0)
                            Image(systemName: expanded ? "chevron.up" : "chevron.down")
                                .font(.caption.bold()).foregroundStyle(Color.muted)
                        }.padding(.vertical, 15).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                        .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                        .accessibilityHint("Shows or hides exercise details.")
                    if expanded {
                        VStack(alignment: .leading, spacing: 14) {
                            ForEach(block.items) { item in
                                VStack(alignment: .leading, spacing: 6) {
                                    if block.isPair { Text(item.displayName).font(.subheadline.bold()) }
                                    ExerciseDetails(item: item, weighted: !workout.isBodyweight)
                                    if !workout.isBodyweight, let weight = item.suggest?.weight {
                                        Text("Suggested weight  \(weight.weightText) lb").font(.subheadline)
                                    }
                                }
                            }
                            Button(store.tracking || store.live?.started == true ? "Resume workout here" : "Start workout here") {
                                start(index)
                            }.buttonStyle(.bordered).frame(minHeight: 44)
                        }.trainingCard().padding(.bottom, 14)
                    }
                }
                Divider()
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func answer(_ nudge: Dashboard.Nudge, _ accept: Bool) {
        struct Answer: Encodable { let from, reason: String; let accept: Bool }
        Task { await store.modify("/api/nudge", Answer(from: nudge.from, reason: nudge.reason, accept: accept)) }
    }
}

extension Plan: Identifiable { var id: String { query } }

private struct IntervalSummary: View {
    let workout: Workout
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Aero intervals", systemImage: "waveform.path.ecg").font(.headline).foregroundStyle(Color.lime)
            ForEach(workout.exercises.filter { $0.aero == true }) { item in
                TrainingLine {
                    Text(item.name).font(.subheadline.bold())
                } trailing: {
                    Text(item.prescription).font(.caption.monospacedDigit()).foregroundStyle(Color.muted)
                }
            }
        }.trainingCard()
    }
}

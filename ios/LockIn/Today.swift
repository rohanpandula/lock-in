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
        // Give the scroll view its actual visible height so keyboard focus
        // and taps cannot land behind the workout controls.
        VStack(spacing: 0) {
            ScrollView {
                content()
                    .frame(maxWidth: 560, alignment: .leading)
                    .padding(.horizontal, 16).padding(.vertical, 18)
                    .frame(maxWidth: .infinity)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            if withFooter, let footer { footer.fixedSize(horizontal: false, vertical: true) }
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
    let openHistory: () -> Void
    @EnvironmentObject var store: TrainingStore
    @State private var training = false
    @State private var previewID: String?
    @State private var review: Plan?
    @State private var replacement: Plan?
    @State private var reviewedDraft: LiveWorkout?
    @State private var changing = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var phoneStart: PhoneStart?
    @State private var startChanged = false
    private var deviceName: String { UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "phone" }

    private struct PhoneStart {
        let selection: ReviewedWorkout
        let index: Int
        var firstMove: String { selection.workout.blocks[index].items.first?.displayName ?? selection.workout.title }
    }

    var body: some View {
        // Keep one presentation host while a saved workout is on screen.
        // Loading a plan can replace the content below an open receipt.
        ZStack {
            if let receipt = store.idleHandoff {
                TonalHandoffScreen(receipt: receipt, openHistory: openHistory)
                    .id(receipt.key + receipt.status)
            } else if let workout = store.workout {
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
        .safeAreaInset(edge: .top, spacing: 0) {
            if startChanged {
                HStack(spacing: 12) {
                    Text("Workout changed. Review it before starting the timer.")
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button("OK") { startChanged = false }.frame(minWidth: 44, minHeight: 44)
                }
                .font(.callout.weight(.medium)).padding(.horizontal).padding(.vertical, 6)
                .background(Color.panel)
            }
        }
        .onChange(of: phoneStart.map(isCurrentStart) ?? true) { _, current in
            if !current, phoneStart != nil { cancelChangedStart() }
        }
        .alert("Track \(phoneStart?.selection.workout.title ?? "workout") on your \(deviceName)?",
               isPresented: Binding(get: { phoneStart != nil }, set: { if !$0 { phoneStart = nil } }),
               presenting: phoneStart) { request in
            Button("Start \(deviceName) timer") {
                guard isCurrentStart(request) else { cancelChangedStart(); return }
                // Starting makes the workout ineligible for Tonal review. Retire the
                // prompt first so its observer cannot mistake our start for a sync.
                phoneStart = nil
                start(request.index)
            }
            Button("Back to plan", role: .cancel) {}
        } message: { request in
            Text("Start with \(request.firstMove). The timer can show a Live Activity on your Lock Screen. Nothing will be sent to Tonal.")
        }
        .alert("Replace the current workout on all devices?", isPresented: $changing) {
            Button("Replace workout", role: .destructive) {
                if let plan = replacement, let reviewedDraft { Task { await store.change(to: plan, reviewed: reviewedDraft) } }
            }
            Button("Keep workout", role: .cancel) {}
        } message: { Text("All numbers and checked sets in this draft will be cleared, including your workout notes.") }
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

    private func isCurrentStart(_ request: PhoneStart) -> Bool {
        store.canReviewTonal && request.selection.matches(store.workout, store.live)
    }

    private func cancelChangedStart() {
        phoneStart = nil
        previewID = nil
        startChanged = true
    }

    private func track(_ workout: Workout, from block: Int? = nil) {
        let index = block ?? (store.tracking ? store.activeBlock : workout.blocks.firstIndex { block in
            block.items.contains { item in store.live?.rows(for: item).contains { !$0.done } ?? true }
        } ?? 0)
        guard workout.blocks.indices.contains(index), let live = store.live else { return }
        startChanged = false
        if store.canReviewTonal {
            phoneStart = PhoneStart(selection: ReviewedWorkout(workout, live: live), index: index)
        } else {
            start(index)
        }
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
        if store.hasPhoneWorkout {
            replacement = plan
            reviewedDraft = store.live
            changing = true
        } else { Task { await store.change(to: plan) } }
    }

    private func briefing(_ workout: Workout) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            TodayHeader()
            if let state = store.dashboard, let day = store.live?.day, day != state.today {
                Label("Continuing your workout from \(dayLabel(day))", systemImage: "calendar")
                    .font(.callout.weight(.medium)).foregroundStyle(Color.lime)
            } else if let result = store.result, result.day == store.dashboard?.today {
                Label("Workout saved to History", systemImage: "checkmark.circle.fill")
                    .font(.callout.weight(.medium)).foregroundStyle(Color.lime)
            }
            VStack(alignment: .leading, spacing: 6) {
                if store.hasPhoneWorkout { Text(deviceName == "iPad" ? "iPad workout" : "Phone workout").kicker() }
                else if store.dashboard?.doneToday == true { Text("Up next").kicker() }
                Text(workout.title).font(.largeTitle.bold()).tracking(-1.2)
                    .fixedSize(horizontal: false, vertical: true)
                Text(workout.planSummary(in: store.live)).font(.subheadline.monospacedDigit()).foregroundStyle(Color.muted)
            }
            if let goal = workout.goal {
                let layout = typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
                    : AnyLayout(HStackLayout(spacing: 12))
                layout {
                    if workout.kind == "LIFT", !workout.isBodyweight {
                        MuscleMap(workout: workout).frame(width: 106, height: 110)
                    }
                    VStack(alignment: .leading, spacing: 7) {
                        Text("Today’s goal").font(.subheadline.bold()).foregroundStyle(Color.lime)
                        Text(goal).font(.subheadline.weight(.medium)).fixedSize(horizontal: false, vertical: true)
                    }
                }.trainingCard()
            } else if workout.kind == "AERO" {
                IntervalSummary(workout: workout)
            } else if !workout.isBodyweight {
                MuscleMap(workout: workout).frame(maxWidth: .infinity).frame(height: 124)
            }
            if let state = store.dashboard {
                Text(workout.effortReason(state.recovery))
                    .font(.subheadline).foregroundStyle(Color.muted).fixedSize(horizontal: false, vertical: true)
            }
            controls(workout)
        }
    }

    private func controls(_ workout: Workout) -> some View {
        let kind = workout.kind
        let aero = kind == "AERO"
        let easy = workout.effort == "easy"
        return VStack(spacing: 9) {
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
            if store.canReviewTonal {
                Button {
                    review = workout.plan
                } label: {
                    HStack { Text("Review for Tonal"); Image(systemName: "arrow.right") }
                }.buttonStyle(LimeButton())
                    .disabled(store.hasPendingEdits || store.offline)
                Button("Track on \(deviceName) instead") { track(workout) }
                    .font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 44)
                    .accessibilityHint("Opens a confirmation before starting the \(deviceName) timer.")
            } else {
                Button { track(workout) } label: {
                    HStack {
                        Text(store.hasPhoneWorkout ? "Resume workout" : "Start workout")
                        Image(systemName: "arrow.right")
                    }
                }.buttonStyle(LimeButton())
            }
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
                            Button(store.hasPhoneWorkout ? "Resume workout here" : "Start here on \(deviceName)") {
                                track(workout, from: index)
                            }.buttonStyle(.bordered).frame(minHeight: 44)
                        }.trainingCard().padding(.bottom, 14)
                    }
                }
                Divider()
            }
            if let state = store.dashboard {
                PlanReason(recovery: state.recovery, workout: workout, suggestedMinutes: state.next.minutes)
                TrainingWeek(state: state)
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
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func answer(_ nudge: Dashboard.Nudge, _ accept: Bool) {
        struct Answer: Encodable { let from, reason: String; let accept: Bool }
        Task { await store.modify("/api/nudge", Answer(from: nudge.from, reason: nudge.reason, accept: accept)) }
    }
}

extension Plan: Identifiable { var id: String { query } }

extension Workout {
    func planSummary(in live: LiveWorkout? = nil) -> String {
        let setup = isBodyweight ? "Bodyweight" : benchSetups == 0 ? "No bench"
            : "\(benchSetups) bench setup\(benchSetups == 1 ? "" : "s")"
        let dose = kind == "AERO" ? "\(exercises.count) moves" : "\(live?.setCount(in: self) ?? count) sets"
        return "\(minutes) min  ·  \(dose)  ·  \(setup)"
    }
}

private struct TodayHeader: View {
    @EnvironmentObject var store: TrainingStore

    var body: some View {
        TrainingLine {
            Wordmark()
        } trailing: {
            HStack(spacing: 6) {
                Circle().fill(store.offline ? Color.orange : .lime).frame(width: 6, height: 6)
                Text(store.offline || store.hasPendingEdits ? store.syncText : "Today").kicker()
            }.accessibilityElement(children: .combine)
        }
    }
}

private struct TrainingWeek: View {
    let state: Dashboard
    @ScaledMetric(relativeTo: .headline) private var weekWidth: CGFloat = 204
    var body: some View {
        ViewThatFits(in: .horizontal) {
            WeekStrip(day: state.today, week: state.week).frame(minWidth: weekWidth)
            ScrollView(.horizontal) {
                WeekStrip(day: state.today, week: state.week).frame(width: weekWidth)
            }
        }
    }
}

private struct TonalHandoffScreen: View {
    let receipt: TonalHandoff
    let openHistory: () -> Void
    @EnvironmentObject var store: TrainingStore
    @State private var checking = false
    @State private var hiding = false
    @State private var confirmDismiss = false
    @State private var feedback: String?

    var body: some View {
        TrainingPanes(spacing: 20) { _ in
            VStack(alignment: .leading, spacing: 20) {
                TodayHeader()
                if let result = receipt.completion { completed(result) }
                else if receipt.status == "review" {
                    Text("Possible match in History").font(.largeTitle.bold()).tracking(-1)
                    Text(receipt.title).font(.headline)
                    Text("The imported workout has fewer movements than the plan you sent. Review it before logging another session.")
                        .foregroundStyle(Color.muted)
                } else { ready }
            }
        } secondary: { _ in
            VStack(alignment: .leading, spacing: 18) {
                if receipt.completion != nil {
                    Label("Saved to History", systemImage: "checkmark.circle.fill")
                        .font(.headline).foregroundStyle(Color.lime)
                    Text(receipt.title).font(.subheadline).foregroundStyle(Color.muted)
                } else if receipt.status == "review" {
                    Button(action: openHistory) { Text("Review in History") }.buttonStyle(LimeButton())
                    Button { update(dismiss: false) } label: {
                        Text(checking ? "Checking…" : "Check for results").frame(minHeight: 44)
                    }
                } else {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Tonal records your sets.").font(.headline)
                        Text(receipt.autoSync
                             ? "You can close Lock In. We’ll check for your finished workout automatically."
                             : "You can close Lock In. Come back after you finish and check for results.")
                            .font(.subheadline).foregroundStyle(Color.muted)
                    }
                    Button { update(dismiss: false) } label: {
                        Text(checking ? "Checking…" : "Check for results")
                    }.buttonStyle(LimeButton())
                }
                if let feedback {
                    Text(feedback).font(.callout).foregroundStyle(Color.muted)
                }
                if receipt.completion != nil {
                    Button { update(dismiss: true) } label: {
                        Text(hiding ? "Loading…" : "See next plan")
                    }.buttonStyle(LimeButton())
                } else {
                    Button { confirmDismiss = true } label: {
                        Text("Back to planning").frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                    }
                }
                if let state = store.dashboard { TrainingWeek(state: state) }
            }
        }
        .disabled(store.busy || store.hasPendingEdits || checking || hiding)
        .alert("Return to planning?", isPresented: $confirmDismiss) {
            Button("Hide on all devices") { update(dismiss: true) }
            Button("Keep on Today", role: .cancel) {}
        } message: {
            Text("This hides these instructions on all your devices. The workout stays on Tonal and your History is unchanged.")
        }
    }

    private var ready: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Ready on Tonal").font(.largeTitle.bold()).tracking(-1)
            Text("On your trainer, open **Custom** and select this workout.")
            VStack(alignment: .leading, spacing: 10) {
                Label("Saved to Tonal", systemImage: "checkmark.circle.fill")
                    .font(.subheadline.bold()).foregroundStyle(Color.lime)
                Text(receipt.title).font(.title.bold()).textSelection(.enabled)
                Text("\(receipt.workout)  ·  \(receipt.minutes) min")
                    .font(.subheadline).foregroundStyle(Color.muted)
            }.trainingCard()
        }
    }

    @ViewBuilder private func completed(_ result: TonalHandoff.Result) -> some View {
        let duration = result.minutes.map { "  ·  \($0) min" } ?? ""
        VStack(alignment: .leading, spacing: 8) {
            Text("Imported from Tonal").kicker()
            Text(result.headline).font(.largeTitle.bold()).tracking(-1)
            Text("\(receipt.workout)  ·  \(result.sets) sets\(duration)")
                .font(.subheadline).foregroundStyle(Color.muted)
        }
        VStack(alignment: .leading, spacing: 14) {
            Text(result.detail).font(.headline)
            Divider()
            Text("Next time").kicker()
            Text(result.next).font(.title3.bold()).foregroundStyle(Color.lime)
        }.trainingCard()
    }

    private func update(dismiss: Bool) {
        guard !checking, !hiding else { return }
        checking = !dismiss
        hiding = dismiss
        feedback = nil
        Task {
            defer { checking = false; hiding = false }
            do {
                try await store.updateHandoff(key: receipt.key, dismiss: dismiss)
                if !dismiss, store.idleHandoff?.key == receipt.key, store.idleHandoff?.status == "sent" {
                    feedback = "No matching workout yet. After you finish on Tonal, give it a few minutes and check again."
                }
            } catch {
                feedback = error.localizedDescription
            }
        }
    }
}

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

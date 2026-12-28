import SwiftUI

// A rest or interval can appear on both sides of a fold. Tick once for the
// entire screen, on the deadline's second boundaries, and stop at zero.
extension WorkoutTiming: TimelineSchedule {
    func entries(from startDate: Date, mode: TimelineScheduleMode) -> some Sequence<Date> {
        countdownDates(from: startDate)
    }
}

private extension EnvironmentValues {
    @Entry var workoutTime: Date = .now
}

private struct SetField: Hashable {
    let exercise: String
    let index: Int
    let weight: Bool
    var id: String { exercise + "-\(index)-" + (weight ? "weight" : "reps") }
    var guidance: String {
        weight ? "Enter a weight from 0 to 1,000 lb, such as 47.5." : "Enter a whole number from 1 to 500 for reps."
    }
}

struct SessionScreen: View {
    @EnvironmentObject var store: TrainingStore
    @Environment(\.dismiss) private var dismiss
    @State private var showAll = false
    private struct SwapDecision: Identifiable {
        let item: Exercise
        let reviewed: LiveWorkout
        var id: String { item.id }
    }
    @State private var swap: SwapDecision?
    @State private var confirmLog = false
    // Keep rejected typing through focus changes, exercise switches and folds.
    // A Watch or Live Activity must not confirm the previous number in its place.
    @State private var rejected: [SetField: String] = [:]
    @State private var discardTyping = false
    private var notes: String { store.live?.notes ?? "" }
    @FocusState private var field: String?
    @ObservedObject private var watch = WatchBridge.shared
    @ObservedObject private var alarms = RestAlerts.shared

    var body: some View {
        NavigationStack {
            Group {
                if let result = store.result {
                    WorkoutComplete(result: result, done: { dismiss() })
                        .onChange(of: store.result?.id) { _, _ in
                            if store.result == nil { dismiss() }
                        }
                } else if let workout = store.workout, let live = store.live {
                    let session = training(workout, live)
                    TimelineView(store.timing) { tick in
                        session.environment(\.workoutTime, tick.date)
                    }
                    .onChange(of: live.day) { _, _ in dismiss() }
                    .onChange(of: store.tracking) { _, active in
                        if !active && store.result == nil { dismiss() }
                    }
                    .onChange(of: store.dashboard?.week.done) { old, new in
                        if let old, let new, new > old && live.plan == nil && !store.busy { dismiss() }
                    }
                } else { ProgressView() }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.ink)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) { Wordmark() }
                if store.result == nil {
                    ToolbarItem(placement: .cancellationAction) {
                        Button {
                            if rejected.isEmpty { dismiss() }
                            else { discardTyping = true }
                        } label: { Label("Minimize workout", systemImage: "chevron.down") }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        if let issue = rejected.keys.first, !store.conflict, store.pendingSwap == nil {
                            Button("Fix entry") { review(issue) }
                                .font(.caption.weight(.semibold)).tint(.orange)
                        } else {
                            Button(store.syncText) { Task { await store.poll(force: true) } }
                                .font(.caption.weight(.semibold)).disabled(store.saving || store.conflict)
                        }
                    }
                }
            }
        }
        .preferredColorScheme(.dark).tint(Color.lime)
        .onChange(of: field != nil || confirmLog || !rejected.isEmpty) { _, editing in
            store.editing = editing
        }
        .alert("Discard invalid entries?", isPresented: $discardTyping) {
            Button(store.conflict ? "Stay here" : "Keep editing", role: .cancel) {}
            Button("Discard and minimize", role: .destructive) { dismiss() }
        } message: {
            if store.conflict {
                Text("Minimizing discards the invalid text and keeps your last valid numbers. Choosing Reload and confirming replaces this draft with the other device’s workout.")
            } else {
                Text("Only the last valid numbers will remain in your draft. Edited sets will stay unchecked.")
            }
        }
        .onAppear { store.sessionPresented = true }
        .onDisappear {
            store.sessionPresented = false
            store.editing = false
            Task { await store.save() }
        }
        .onChange(of: store.live?.plan) { old, current in
            if old != nil && current != old && !store.busy && store.result == nil { dismiss() }
        }
        .sheet(item: $swap) { plan in SwapSheet(item: plan.item, reviewed: plan.reviewed) }
        .alert(unchecked > 0 ? "Review unchecked sets" : "Finish workout?", isPresented: $confirmLog) {
            if unchecked > 0 {
                Button("Review entries") { reviewEntries() }
                if let checked = store.live?.checked, checked > 0 {
                    Button("Log only \(checked) checked", role: .destructive) {
                        Task { _ = await store.log(notes: notes, omitUnchecked: true) }
                    }
                }
            } else {
                Button("Log session") { Task { _ = await store.log(notes: notes) } }
            }
            Button("Keep training", role: .cancel) {}
        } message: {
            if let today = store.dashboard?.today, let day = store.live?.day, day != today {
                Text("Saving for \(dayLabel(day)).")
            }
            if unchecked > 0 {
                Text("\(unchecked) unchecked \(unchecked == 1 ? "set has" : "sets have") numbers. Check the sets you finished or clear the numbers. Logging only checked sets discards those entries.")
            } else if let checked = store.live?.checked, checked > 0 {
                Text("Save \(checked) checked \(checked == 1 ? "entry" : "entries") to History?")
            } else {
                Text("No sets checked. Log the whole workout as done without weights or reps?")
            }
        }
        .warningAlert("Workout", message: $store.warning, visible: swap == nil)
    }

    private var unchecked: Int { store.live?.uncheckedCount ?? 0 }

    private func reviewEntries() {
        guard let live = store.live, let item = store.workout?.exercises.first(where: {
            live.rows(for: $0).contains { $0.started && !$0.done }
        }) else {
            store.warning = "These entries belong to a replaced exercise. Review the checked sets before saving."
            return
        }
        select(item)
    }

    private func select(_ item: Exercise) {
        field = nil
        showAll = false
        store.focusMovement(item)
    }

    private func reveal(_ input: String?, in proxy: ScrollViewProxy) {
        guard let input else { return }
        // Keep exercise guidance above the selected set when space permits.
        proxy.scrollTo(input, anchor: input == "notes" ? .center : UnitPoint(x: 0.5, y: 0.82))
    }

    private func training(_ workout: Workout, _ live: LiveWorkout) -> some View {
        let total = live.setCount(in: workout)
        return ScrollViewReader { proxy in
            TrainingPanes(spacing: 14, footer: workoutFooter) { split in
                VStack(alignment: .leading, spacing: 12) {
                    if split, let state = store.activitySnapshot {
                        TabletopCue(state: state, bpm: watch.heartRate, invalid: Set(rejected.keys))
                    } else {
                        TrainingLine {
                            Text(workout.title).font(.headline)
                        } trailing: {
                            if let bpm = watch.heartRate { PulseLabel(bpm: bpm) }
                        }
                    }
                    Text("\(workout.minutes) min   ·   \(live.checked) of \(total) complete").kicker()
                    ProgressView(value: Double(live.checked), total: Double(max(1, total)))
                        .tint(.lime).animation(.smooth, value: live.checked)
                    if split { exerciseList(workout, live) }
                }
            } secondary: { split in
                VStack(alignment: .leading, spacing: 16) {
                    if workout.blocks.indices.contains(store.activeBlock) {
                        let block = workout.blocks[store.activeBlock]
                        if block.items.indices.contains(store.activeMovement) {
                            let item = block.items[store.activeMovement]
                            TrainingLine {
                                Text("Block \(store.activeBlock + 1) of \(workout.blocks.count)").kicker()
                            } trailing: {
                                if !split {
                                    Button {
                                        field = nil
                                        withAnimation(.snappy) { showAll.toggle() }
                                    } label: {
                                        Label(showAll ? "Close list" : "View all", systemImage: showAll ? "xmark" : "list.bullet")
                                            .font(.subheadline.bold()).frame(minHeight: 44)
                                    }
                                }
                            }.id("focus")
                            if !split && showAll { exerciseList(workout, live) }
                            if live.checked == total {
                                Label("All exercises complete", systemImage: "checkmark.circle.fill")
                                    .font(.headline).foregroundStyle(Color.lime)
                                finishButton
                            }
                            editor(item, block: block, live: live)
                        }
                    }
                    if unchecked > 0 {
                        Button(action: reviewEntries) {
                            Label("Review \(unchecked) unchecked \(unchecked == 1 ? "set" : "sets") with numbers",
                                  systemImage: "exclamationmark.circle")
                                .font(.subheadline.weight(.medium)).foregroundStyle(.orange).frame(minHeight: 44)
                        }
                    }
                    TextField("Workout notes (optional)", text: Binding(get: { notes }, set: store.editNotes), axis: .vertical)
                        .focused($field, equals: "notes").lineLimit(1...5).trainingCard().id("notes")
                    if live.checked != total { finishButton }
                    if let message = alarms.message, alarms.enabled {
                        Text(message).font(.footnote).foregroundStyle(.orange)
                    }
                    if let message = store.activityMessage {
                        Text(message).font(.footnote).foregroundStyle(Color.muted)
                    }
                    if store.allowActivity {
                        Button {
                            if store.displayingActivity { store.hideActivity() }
                            else { store.showActivity() }
                        } label: {
                            Label(store.displayingActivity ? "End Live Activity" : "Start Live Activity", systemImage: "waveform.path.ecg")
                                .font(.subheadline.weight(.medium)).frame(maxWidth: .infinity, minHeight: 44)
                        }
                    }
                }
                // The system scrolls just far enough for the caret. Keep the
                // full set row visible as the keypad or pane changes size.
                .onGeometryChange(for: CGSize.self) { $0.bounds(of: .scrollView)?.size ?? .zero } action: { _ in
                    reveal(field, in: proxy)
                }
                .onChange(of: field) { _, target in
                    reveal(target, in: proxy)
                }
            }
            .disabled(store.busy || store.conflict)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: [store.activeBlock, store.activeMovement]) { _, _ in
                showAll = false
                withAnimation(.snappy) { proxy.scrollTo("focus", anchor: .top) }
            }
            .onChange(of: live.checked) { _, count in
                if count == total { withAnimation(.snappy) { proxy.scrollTo("focus", anchor: .top) } }
            }
        }
    }

    private func review(_ issue: SetField) {
        guard let item = store.workout?.exercises.first(where: { $0.id == issue.exercise }) else { return }
        select(item)
        field = issue.id
    }

    private var finishButton: some View {
        Button(store.busy ? "Saving…" : "Log session") {
            field = nil
            if let bad = rejected.keys.first, let item = store.workout?.exercises.first(where: { $0.id == bad.exercise }) {
                select(item)
                store.warning = "Check set \(bad.index + 1) of \(item.displayName). " + bad.guidance
                return
            }
            confirmLog = true
        }.buttonStyle(LimeButton()).disabled(store.offline || store.busy)
    }

    // Connection changes must not move a set under the user's finger. Keep
    // status and rest controls on the editor side, including in tabletop use.
    private var workoutFooter: AnyView? {
        guard field != nil || store.conflict || store.offline || store.timing.restEnd != nil else { return nil }
        return AnyView(VStack(spacing: 0) {
            if store.conflict || store.offline {
                Label(store.conflict ? "Another device saved a change. Minimize this workout to review the conflict." :
                        store.pendingSwap?.message ?? "Offline. Your draft stays on this device until you reconnect.",
                      systemImage: "exclamationmark.triangle")
                    .font(.footnote).foregroundStyle(.orange)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16).padding(.vertical, 8)
                    .background(Color.panel)
            }
            if let end = store.timing.restEnd {
                RestBar(end: end, cancel: { store.timing.stopClock() }, extend: { store.addRestTime(15) })
            }
            // A floating keyboard accessory can sit directly on the next
            // checkmark. Reserve a separate row on the editor side instead.
            if let current = field {
                HStack {
                    if current.hasSuffix("-weight") {
                        Button {
                            field = String(current.dropLast("-weight".count)) + "-reps"
                        } label: {
                            Text("Enter reps").frame(minHeight: 44).contentShape(Rectangle())
                        }
                    }
                    Spacer()
                    Button { field = nil } label: {
                        Text("Done").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                    }
                }
                .font(.body.weight(.semibold))
                .padding(.horizontal, 16)
                .background(Color.panel)
            }
        })
    }

    private func exerciseList(_ workout: Workout, _ live: LiveWorkout) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(workout.blocks.enumerated()), id: \.element.id) { index, block in
                if index > 0 { Divider() }
                ForEach(Array(block.items.enumerated()), id: \.element.id) { position, item in
                    let rows = live.rows(for: item)
                    let checked = rows.filter(\.done).count
                    let selected = index == store.activeBlock && position == store.activeMovement
                    Button { select(item) } label: {
                        HStack(spacing: 12) {
                            Text("\(index+1)" + (block.isPair ? (position == 0 ? "A" : "B") : ""))
                                .font(.subheadline.monospaced().bold()).foregroundStyle(selected ? Color.lime : Color.muted)
                            Text(item.displayName).multilineTextAlignment(.leading)
                                .font(.subheadline.bold()).fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            if checked == rows.count {
                                Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.lime)
                            } else {
                                Text("\(checked)/\(rows.count)").font(.caption.monospacedDigit())
                                    .foregroundStyle(rows.contains { $0.started && !$0.done } ? Color.orange : Color.muted)
                            }
                        }.frame(minHeight: 44).padding(.vertical, 4).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityValue("\(checked) of \(rows.count) complete")
                        .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
        }.trainingCard()
    }

    private func editor(_ item: Exercise, block: Workout.Block, live: LiveWorkout) -> some View {
        let rows = live.rows(for: item)
        let index = rows.firstIndex { !$0.done }
        return VStack(alignment: .leading, spacing: 12) {
            if block.isPair {
                let letter = store.activeMovement == 0 ? "A" : "B"
                Text("Superset \(letter)" + (index.map { "  ·  Round \($0 + 1) of \(rows.count)" } ?? "")).kicker()
            }
            Text(item.displayName).font(.title.bold()).tracking(-0.7)
                .fixedSize(horizontal: false, vertical: true)
            if block.isPair, let index {
                if let partner = block.partner(of: item, at: index, in: live) {
                    Label("Then \(partner.displayName) without rest", systemImage: "arrow.right")
                        .font(.subheadline.weight(.medium))
                } else {
                    Label("Rest \(item.rest)s after this pair", systemImage: "timer")
                        .font(.subheadline.weight(.medium))
                }
            }
            ExerciseEditor(item: item, paired: block.isPair, field: $field, rejected: $rejected) { snapshot in
                field = nil
                swap = SwapDecision(item: item, reviewed: snapshot)
            }
            if let next = store.nextMovement(after: item) {
                Divider()
                Button { select(next) } label: {
                    Label("Go to \(next.displayName)", systemImage: "arrow.right.circle")
                        .font(.subheadline.bold()).multilineTextAlignment(.leading).frame(minHeight: 44)
                }
            }
        }.trainingCard().id(item.id)
    }
}

// Shared by the read-only preview and the active set editor.
struct ExerciseDetails: View {
    let item: Exercise
    let weighted: Bool

    var body: some View {
        Group {
            Text([item.prescription, item.modeLabel, item.bench, item.straps == true ? "Straps" : nil]
                .compactMap { $0 }.joined(separator: " · "))
                .font(.subheadline.weight(.medium)).foregroundStyle(Color.lime)
            if let setup = item.setup { Text(setup).font(.subheadline) }
            if let target = item.target { Text(target).font(.subheadline).foregroundStyle(Color.muted) }
            if let previous = item.previous, !previous.sets.isEmpty {
                let label = previous.easy == true ? "Last time · Easy" : "Last time"
                Text(label + "  " + previous.sets.map(\.summary).joined(separator: "  ·  "))
                    .font(.footnote.monospacedDigit()).foregroundStyle(Color.muted)
            }
            if weighted, let prep = item.warmup {
                Text("Warm-up  " + prep.map { level in
                    let load = level.weight.map { $0.weightText + " lb" } ?? "\(level.pct)%"
                    return "\(load) × \(level.reps)"
                }.joined(separator: "  ·  ")).font(.footnote.monospacedDigit())
            }
        }
    }
}

private struct ExerciseEditor: View {
    @EnvironmentObject var store: TrainingStore
    let item: Exercise
    let paired: Bool
    var field: FocusState<String?>.Binding
    @Binding var rejected: [SetField: String]
    let onSwap: (LiveWorkout) -> Void
    @State private var confirmSwap = false
    @State private var beforeConfirmation: LiveWorkout?
    @State private var rawWeight: (id: String, value: String)?
    @ScaledMetric(relativeTo: .caption) private var columnWidth: CGFloat = 36
    private var weighted: Bool { store.workout?.isBodyweight != true }

    var body: some View {
        let rows = store.live?.rows(for: item) ?? []
        VStack(alignment: .leading, spacing: 11) {
            ExerciseDetails(item: item, weighted: weighted)
            if item.aero == true, let first = rows.first {
                IntervalTimer(item: item)
                Button {
                    field.wrappedValue = nil
                    var row = first
                    row.done.toggle()
                    store.edit(row, in: item, at: 0)
                } label: {
                    Label(first.done ? "Completed" : "Mark done", systemImage: first.done ? "checkmark.circle.fill" : "circle")
                        .frame(maxWidth: .infinity, minHeight: 44)
                }.buttonStyle(.bordered)
            } else {
                HStack(spacing: 8) {
                    Text("Set").lineLimit(1).minimumScaleFactor(0.7).frame(width: columnWidth)
                    if weighted { Text("lb").frame(maxWidth: .infinity) }
                    Text("Reps").frame(maxWidth: .infinity)
                    Spacer().frame(width: 44)
                }.kicker()
                ForEach(rows.indices, id: \.self) { index in
                    rowView(rows[index], index, current: index == rows.firstIndex { !$0.done })
                    if let issue = invalidField(at: index) {
                        Text("Unsaved. " + issue.guidance).font(.footnote).foregroundStyle(.orange)
                    }
                }
                HStack(spacing: 10) {
                    Label(paired ? "\(item.rest)s after each pair" : "\(item.rest)s rest", systemImage: "timer")
                        .foregroundStyle(Color.muted)
                    Spacer()
                    if item.alts?.isEmpty == false {
                        Button {
                            if let issue = rejected.keys.first(where: { $0.exercise == item.id }) {
                                store.warning = "Check set \(issue.index + 1) before swapping. " + issue.guidance
                            } else if rows.contains(where: \.done) {
                                store.warning = "Uncheck completed sets before swapping this exercise."
                            } else if rows.contains(where: \.started) {
                                // The discard decision starts here, before the replacement list.
                                beforeConfirmation = store.live
                                confirmSwap = true
                            } else if let current = store.live { onSwap(current) }
                        } label: {
                            Text("Swap exercise").frame(minHeight: 44).contentShape(Rectangle())
                        }.disabled(store.offline)
                    }
                }.font(.footnote.weight(.medium))
            }
        }
        .alert("Leave these unchecked numbers out of your workout?", isPresented: $confirmSwap) {
            Button("Choose a replacement") {
                if let beforeConfirmation { onSwap(beforeConfirmation) }
            }
            Button("Cancel", role: .cancel) { beforeConfirmation = nil }
        }
    }

    private func invalidField(at index: Int) -> SetField? {
        rejected.keys.first { $0.exercise == item.id && $0.index == index }
    }

    private func rowView(_ row: SetEntry, _ index: Int, current: Bool) -> some View {
        HStack(spacing: 8) {
            Text("\(index+1)").frame(width: columnWidth)
                .foregroundStyle(current ? Color.lime : row.done ? Color.muted : Color.white)
            if weighted { entry(index, weight: true) }
            entry(index, weight: false)
            Button {
                if let issue = invalidField(at: index) {
                    store.warning = issue.guidance
                    return
                }
                var next = row
                next.done.toggle()
                if next.done {
                    if weighted && (next.w ?? "").isEmpty { next.w = item.suggest?.weight.weightText ?? "" }
                    if (next.r ?? "").isEmpty { next.r = item.reps?.last.map(String.init) ?? "" }
                    guard let count = Int(next.r ?? ""), (1...500).contains(count),
                          next.w?.isEmpty != false || Double(next.w ?? "").map({ (0...1000).contains($0) }) == true else {
                        store.warning = weighted ? "Enter 1–500 reps and a weight of 0–1,000 lb." : "Enter 1–500 reps."
                        return
                    }
                }
                field.wrappedValue = nil
                store.edit(next, in: item, at: index)
            } label: {
                ZStack {
                    Circle().fill(row.done ? Color.lime : .clear).frame(width: 35, height: 35)
                    Circle().strokeBorder(row.done || current ? Color.lime : Color.muted.opacity(0.65), lineWidth: current ? 2.5 : 1.5)
                        .frame(width: 35, height: 35)
                    if row.done { Image(systemName: "checkmark").font(.body.bold()).foregroundStyle(Color.ink) }
                }.frame(width: 44, height: 44).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityLabel("\(item.displayName) set \(index+1) done")
                .accessibilityValue(row.done ? "Yes" : "No")
                .sensoryFeedback(.success, trigger: row.done) { _, now in now }
        }.font(.body.monospacedDigit().weight(.medium))
    }

    private func entry(_ index: Int, weight: Bool) -> some View {
        let input = SetField(exercise: item.id, index: index, weight: weight)
        let id = input.id
        let placeholder = weight ? item.suggest?.weight.weightText ?? "—" : item.repRange
        let value = Binding<String> {
            guard let rows = store.live?.rows(for: item), rows.indices.contains(index) else { return "" }
            if let pending = rejected[input] { return pending }
            if weight, field.wrappedValue == id, rawWeight?.id == id, let rawWeight {
                return rawWeight.value
            }
            return (weight ? rows[index].w : rows[index].r) ?? ""
        } set: { raw in
            guard let rows = store.live?.rows(for: item), rows.indices.contains(index) else { return }
            var updated = rows[index]
            let accepted = updated.editNumber(raw, weight: weight)
            if !accepted { rejected[input] = raw }
            else if rejected[input] != nil { rejected[input] = nil }
            if weight {
                // Keep the keyboard's separator until editing ends. Reformatting
                // mid-keystroke can drop the digit immediately after the comma.
                rawWeight = (id, raw)
            }
            store.edit(updated, in: item, at: index)
        }
        return TextField(placeholder, text: value)
            .accessibilityLabel("\(item.displayName) set \(index+1) \(weight ? "weight in pounds" : "reps")")
            .multilineTextAlignment(.center).setEntryKeyboard(weight: weight)
            .focused(field, equals: id).frame(maxWidth: .infinity, minHeight: 44)
            .onChange(of: field.wrappedValue) { old, new in
                if old == id && new != id && rawWeight?.id == id { rawWeight = nil }
            }
            .background(Color.ink, in: RoundedRectangle(cornerRadius: 9))
            .overlay(RoundedRectangle(cornerRadius: 9)
                .strokeBorder(rejected[input] != nil ? Color.orange : field.wrappedValue == id ? .lime : .rule))
            .id(id)
    }
}

struct SwapSheet: View {
    let item: Exercise
    @EnvironmentObject var store: TrainingStore
    @Environment(\.dismiss) private var dismiss
    @State private var reason = "today"
    @State private var reviewed: LiveWorkout?
    private var changed: Bool {
        guard let reviewed else { return false }
        return store.live?.matches(reviewed) != true
    }

    init(item: Exercise, reviewed: LiveWorkout? = nil) {
        self.item = item
        _reviewed = State(initialValue: reviewed)
    }

    @State private var saving = false
    @State private var issue: String?
    var body: some View {
        NavigationStack {
            List {
                Section("Replace \(item.displayName)") {
                    Picker("Reason", selection: $reason) {
                        Text("Today only").tag("today")
                        Text("Dislike").tag("dislike")
                        Text("Pain").tag("pain")
                    }.pickerStyle(.segmented)
                    Text(reason == "pain" ? "Rest this exercise for two weeks." :
                            reason == "dislike" ? "Repeated swaps help tune your rotation." : "This change only applies today.")
                        .font(.subheadline).foregroundStyle(Color.muted)
                }
                if changed && !saving {
                    Text("This workout changed. Cancel and review the newer entries before swapping.").foregroundStyle(.orange)
                } else if let issue { Text(issue).foregroundStyle(.orange) }
                Section("Same muscle group") {
                    ForEach(item.alts ?? [], id: \.key) { choice in
                        Button {
                            guard let reviewed, !saving else { return }
                            saving = true
                            issue = nil
                            Task {
                                defer { saving = false }
                                do {
                                    try await store.swap(from: item.key, to: choice.key, reason: reason, reviewed: reviewed)
                                    dismiss()
                                } catch let error as LockAPIError where error.status == 409 {
                                    dismiss()
                                } catch let error as LockAPIError where error.status == 401 {
                                    store.report(error)
                                } catch {
                                    issue = error.localizedDescription
                                }
                            }
                        } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(choice.name)
                                if let bench = choice.bench { Text(bench).font(.caption).foregroundStyle(Color.muted) }
                            }
                        }
                    }
                }
            }.disabled(store.busy || saving || changed || reviewed == nil)
            .navigationTitle("Swap exercise").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) } }
        }
        .onAppear { if reviewed == nil { reviewed = store.live } }
        .interactiveDismissDisabled(saving)
        .presentationDetents([.medium, .large])
    }
}

private struct RestBar: View {
    @Environment(\.workoutTime) private var time
    let end: Date
    let cancel, extend: () -> Void
    var body: some View {
        let left = max(0, Int(ceil(end.timeIntervalSince(time))))
        TrainingLine {
            Label(left > 0 ? "Rest  \(left)s" : "Rest complete", systemImage: "timer")
                .font(.headline.monospacedDigit()).foregroundStyle(Color.lime)
        } trailing: {
            HStack(spacing: 18) {
                Button(action: extend) {
                    Text("+15s").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                Button(action: cancel) {
                    Text(left > 0 ? "Skip" : "Done").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
            }
        }.padding(.horizontal, 18).padding(.vertical, 4)
            .background(Color.panel)
            .sensoryFeedback(.success, trigger: left == 0) { _, complete in complete }
    }
}

private struct IntervalTimer: View {
    @Environment(\.workoutTime) private var time
    let item: Exercise
    @EnvironmentObject var store: TrainingStore
    var body: some View {
        let clock = store.timing.clock(for: item, now: time)
        TrainingLine {
            VStack(alignment: .leading, spacing: 4) {
                Text("Round \(clock.round) of \(item.rounds ?? 1)").kicker()
                Text(clock.phase == .finished ? "Finished" : "\(clock.phase.rawValue)  \(clock.seconds)s")
                    .font(.title3.monospacedDigit().bold())
            }
        } trailing: {
            HStack {
                if let action = clock.action {
                    Button {
                        store.focusMovement(item)
                        store.timing.toggle(item)
                    } label: {
                        Image(systemName: clock.phase == .work || clock.phase == .rest ? "pause.fill" : "play.fill")
                            .frame(width: 44, height: 44)
                    }.accessibilityLabel("\(action) intervals")
                }
                Button { store.timing.resetInterval(item.id) } label: {
                    Image(systemName: "arrow.counterclockwise").frame(width: 44, height: 44)
                }.accessibilityLabel("Reset intervals")
            }
        }.sensoryFeedback(.selection, trigger: clock.phase == .rest)
        if let other = store.timing.itemID, other != item.id, clock.action != nil,
           let end = store.timing.intervalEnd, end > time,
           let name = store.workout?.exercises.first(where: { $0.id == other })?.displayName {
            Text("Starting this timer pauses \(name).")
                .font(.footnote).foregroundStyle(Color.muted)
        }
    }
}

private struct PulseLabel: View {
    let bpm: Int
    var body: some View {
        Label("\(bpm) bpm", systemImage: "heart.fill")
            .font(.subheadline.bold().monospacedDigit()).foregroundStyle(.pink)
            .accessibilityLabel("\(bpm) beats per minute")
    }
}

// The upper pane remains legible from the bench while the set editor and
// the rest buttons stay within reach on the lower half of the folded phone.
private struct TabletopCue: View {
    @Environment(\.workoutTime) private var time
    let state: WorkoutAttributes.ContentState
    let bpm: Int?
    let invalid: Set<SetField>
    @EnvironmentObject private var store: TrainingStore
    var body: some View {
        let current = store.workout?.blocks[state.block].items[state.movement]
        VStack(alignment: .leading, spacing: 8) {
            TrainingLine {
                Text("Block \(state.block + 1)").kicker()
            } trailing: {
                if let bpm { PulseLabel(bpm: bpm) }
            }
            Text(current?.displayName ?? state.exercise).font(.largeTitle.bold()).tracking(-1)
                .fixedSize(horizontal: false, vertical: true)
            if let item = current {
                if let end = state.restEnd, end > time {
                    clock("Rest", seconds: Int(ceil(end.timeIntervalSince(time))))
                } else if state.isInterval {
                    let interval = store.timing.clock(for: item, now: time)
                    if interval.phase == .finished {
                        Text("Intervals complete").foregroundStyle(Color.lime).font(.title2.bold())
                    } else {
                        clock(interval.phase.rawValue, seconds: interval.seconds)
                    }
                } else if let rows = store.live?.rows(for: item), let i = rows.firstIndex(where: { !$0.done }) {
                    Text("Set \(i + 1) of \(rows.count)").kicker()
                    if invalid.contains(where: { $0.exercise == item.id && $0.index == i }) {
                        Text("Check your entry").font(.title2.bold()).foregroundStyle(.orange)
                    } else {
                        let reps = (rows[i].r ?? "").isEmpty ? item.repRange : rows[i].r ?? ""
                        let weight = (rows[i].w ?? "").isEmpty ? item.suggest?.weight.weightText : rows[i].w
                        Text((weight.map { $0 + " lb  ×  " } ?? "") + reps + " reps")
                            .font(.title.bold().monospacedDigit()).foregroundStyle(Color.lime)
                    }
                } else { Label("Movement complete", systemImage: "checkmark.circle.fill").font(.title2).foregroundStyle(Color.lime) }
            }
        }
    }

    private func clock(_ title: String, seconds: Int) -> some View {
        TrainingLine {
            Text(title).font(.title2.bold())
        } trailing: {
            Text(String(format: "%d:%02d", seconds / 60, seconds % 60))
                .font(.system(size: 48, weight: .bold, design: .rounded).monospacedDigit()).foregroundStyle(Color.lime)
        }
    }
}

private struct WorkoutComplete: View {
    @EnvironmentObject private var store: TrainingStore
    let result: WorkoutResult
    let done: () -> Void
    @State private var appeared = false
    @State private var refreshing = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                VStack(alignment: .leading, spacing: 10) {
                    Label("Saved to History", systemImage: "checkmark.circle.fill")
                        .font(.headline).foregroundStyle(Color.lime)
                    Text("Workout complete").font(.largeTitle.bold()).tracking(-1.2)
                    Text(result.title).font(.title3.weight(.medium)).foregroundStyle(Color.muted)
                }
                if result.sets > 0 || result.rounds > 0 {
                    VStack(alignment: .leading, spacing: 14) {
                        if result.sets > 0 {
                            total("Sets", result.sets.formatted())
                            total("Reps", result.reps.formatted())
                        }
                        if result.volume > 0 {
                            total("Volume", result.volume.formatted(.number.precision(.fractionLength(0...2))) + " lb")
                        }
                        if result.rounds > 0 { total("Aero rounds", result.rounds.formatted()) }
                    }.trainingCard()
                }
                if !result.records.isEmpty {
                    VStack(alignment: .leading, spacing: 12) {
                        Label(result.records.count == 1 ? "Personal record" : "Personal records", systemImage: "trophy.fill")
                            .font(.title3.bold()).foregroundStyle(Color.lime)
                        ForEach(result.records.indices, id: \.self) { i in
                            Text(result.records[i]).font(.body.weight(.medium))
                        }
                    }.trainingCard()
                }
                if let feedback = result.next, !feedback.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("From this workout").kicker()
                        Text(feedback).font(.subheadline).foregroundStyle(Color.muted)
                    }
                }
                VStack(alignment: .leading, spacing: 8) {
                    Text("Up next").kicker()
                    if let next = store.workout {
                        Text("\(next.title) · \(next.minutes) min").font(.title3.bold())
                    } else if store.offline || store.loadFailed {
                        Text("Reconnect to see your next workout.").foregroundStyle(Color.muted)
                        Button(refreshing ? "Loading…" : "Reload plan") {
                            refreshing = true
                            Task {
                                await store.refresh()
                                refreshing = false
                            }
                        }.disabled(refreshing || store.busy).frame(minHeight: 44)
                    } else { ProgressView("Loading your next workout…") }
                }
                Button("Done", action: done).buttonStyle(LimeButton())
            }.frame(maxWidth: 520, alignment: .leading).padding(22).frame(maxWidth: .infinity)
        }
        .onAppear { appeared = true }
        .sensoryFeedback(.success, trigger: appeared)
    }

    private func total(_ title: String, _ value: String) -> some View {
        TrainingLine {
            Text(title).font(.subheadline.weight(.medium)).foregroundStyle(Color.muted)
        } trailing: {
            Text(value).font(.title2.monospacedDigit().bold()).foregroundStyle(Color.lime)
        }
    }
}

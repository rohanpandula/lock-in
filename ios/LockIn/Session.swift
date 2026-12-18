import SwiftUI

struct SessionScreen: View {
    @EnvironmentObject var store: TrainingStore
    @Environment(\.dismiss) private var dismiss
    @State private var showAll = false
    @State private var swap: Exercise?
    @State private var confirmLog = false
    @State private var notes = ""
    @FocusState private var field: String?
    @ObservedObject private var watch = WatchBridge.shared
    @ObservedObject private var alarms = RestAlerts.shared

    var body: some View {
        NavigationStack {
            Group {
                if let result = store.result {
                    WorkoutComplete(result: result, done: { dismiss() })
                } else if let workout = store.workout, let live = store.live {
                    training(workout, live)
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
                        Button { dismiss() } label: { Label("Minimize workout", systemImage: "chevron.down") }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(store.syncText) { Task { await store.poll(force: true) } }
                            .font(.caption.weight(.semibold)).disabled(store.saving || store.conflict)
                    }
                    ToolbarItemGroup(placement: .keyboard) {
                        Spacer()
                        Button("Done") { field = nil }
                    }
                }
            }
        }
        .preferredColorScheme(.dark).tint(Color.lime)
        .onChange(of: field) { _, value in store.editing = value != nil || confirmLog }
        .onChange(of: confirmLog) { _, showing in store.editing = showing || field != nil }
        .onDisappear { store.editing = false; Task { await store.save() } }
        .onChange(of: store.live?.plan) { old, current in
            if old != nil && current != old && !store.busy && store.result == nil { dismiss() }
        }
        .sheet(item: $swap) { item in SwapSheet(item: item) }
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
            if unchecked > 0 {
                Text("\(unchecked) unchecked \(unchecked == 1 ? "set has" : "sets have") numbers. Check the sets you finished or clear the numbers. Logging only checked sets discards those entries.")
            } else if let checked = store.live?.checked, checked > 0 {
                Text("Save \(checked) checked \(checked == 1 ? "entry" : "entries") to History?")
            } else {
                Text("No sets checked. Log the whole workout as done without weights or reps?")
            }
        }
        .alert("Workout", isPresented: Binding(get: { store.warning != nil }, set: { if !$0 { store.warning = nil } })) {
            Button("OK") { store.warning = nil }
        } message: { Text(store.warning ?? "") }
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

    private func training(_ workout: Workout, _ live: LiveWorkout) -> some View {
        ScrollViewReader { proxy in
            TrainingPanes(spacing: 14, footer: restBar) { split in
                VStack(alignment: .leading, spacing: 12) {
                    if split, let state = store.activitySnapshot {
                        TabletopCue(state: state, bpm: watch.heartRate)
                    } else {
                        TrainingLine {
                            Text(workout.title).font(.headline)
                        } trailing: {
                            if let bpm = watch.heartRate { PulseLabel(bpm: bpm) }
                        }
                    }
                    Text("\(workout.minutes) min   ·   \(live.checked) of \(workout.count) complete").kicker()
                    ProgressView(value: Double(live.checked), total: Double(max(1, workout.count)))
                        .tint(.lime).animation(.smooth, value: live.checked)
                    if store.conflict || store.offline {
                        Label(store.conflict ? "Another device saved a change. Minimize this workout to review the conflict." :
                                "Offline. Your draft stays on this device until you reconnect.",
                              systemImage: "exclamationmark.triangle")
                            .font(.footnote).foregroundStyle(.orange)
                    }
                    if let message = alarms.message, alarms.enabled {
                        Text(message).font(.footnote).foregroundStyle(.orange)
                    }
                    if let message = store.activityMessage {
                        Text(message).font(.footnote).foregroundStyle(Color.muted)
                    }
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
                            if live.checked == workout.count {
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
                    TextField("Workout notes (optional)", text: $notes, axis: .vertical)
                        .focused($field, equals: "notes").lineLimit(1...5).trainingCard()
                        .onChange(of: notes) { _, text in notes = String(text.prefix(2000)) }
                    if live.checked != workout.count { finishButton }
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
            }
            .disabled(store.busy || store.conflict)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: [store.activeBlock, store.activeMovement]) { _, _ in
                showAll = false
                withAnimation(.snappy) { proxy.scrollTo("focus", anchor: .top) }
            }
            .onChange(of: live.checked) { _, count in
                if count == workout.count { withAnimation(.snappy) { proxy.scrollTo("focus", anchor: .top) } }
            }
        }
    }

    private var finishButton: some View {
        Button(store.busy ? "Saving…" : "Log session") { field = nil; confirmLog = true }
            .buttonStyle(LimeButton()).disabled(store.offline || store.busy)
    }

    // Keep the controls on the editor side of the fold, including in tabletop use.
    private var restBar: AnyView? {
        guard let end = store.timing.restEnd else { return nil }
        return AnyView(RestBar(end: end, cancel: { store.timing = .init() }, extend: {
            store.timing.restEnd = max(end, Date()).addingTimeInterval(15)
        }))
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
            ExerciseEditor(item: item, paired: block.isPair, field: $field, onSwap: { field = nil; swap = item })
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
            if weighted, let sets = item.last?.sets, !sets.isEmpty {
                Text("Last time  " + sets.map { "\($0.weight.weightText) × \($0.reps)" }.joined(separator: "  ·  "))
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
    let onSwap: () -> Void
    @State private var confirmSwap = false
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
                    Text("Set").frame(width: 32)
                    if weighted { Text("lb").frame(maxWidth: .infinity) }
                    Text("Reps").frame(maxWidth: .infinity)
                    Spacer().frame(width: 44)
                }.kicker()
                ForEach(rows.indices, id: \.self) { index in
                    rowView(rows[index], index, current: index == rows.firstIndex { !$0.done })
                }
                HStack(spacing: 10) {
                    Label(paired ? "\(item.rest)s after each pair" : "\(item.rest)s rest", systemImage: "timer")
                        .foregroundStyle(Color.muted)
                    Spacer()
                    if item.alts?.isEmpty == false {
                        Button("Swap exercise") {
                            if rows.contains(where: \.done) {
                                store.warning = "Uncheck completed sets before swapping this exercise."
                            } else if rows.contains(where: \.started) {
                                confirmSwap = true
                            } else { onSwap() }
                        }.frame(minHeight: 44).disabled(store.offline)
                    }
                }.font(.footnote.weight(.medium))
            }
        }
        .confirmationDialog("Leave these unchecked numbers out of your workout?", isPresented: $confirmSwap, titleVisibility: .visible) {
            Button("Choose a replacement") { onSwap() }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func rowView(_ row: SetEntry, _ index: Int, current: Bool) -> some View {
        HStack(spacing: 8) {
            Text("\(index+1)").frame(width: 32)
                .foregroundStyle(current ? Color.lime : row.done ? Color.muted : Color.white)
            if weighted { entry(index, weight: true) }
            entry(index, weight: false)
            Button {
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
        let id = item.id + "-\(index)-" + (weight ? "weight" : "reps")
        let placeholder = weight ? item.suggest?.weight.weightText ?? "—" : item.repRange
        let value = Binding<String> {
            guard let rows = store.live?.rows(for: item), rows.indices.contains(index) else { return "" }
            return (weight ? rows[index].w : rows[index].r) ?? ""
        } set: { raw in
            guard let rows = store.live?.rows(for: item), rows.indices.contains(index) else { return }
            var updated = rows[index]
            let text = raw.replacingOccurrences(of: ",", with: ".")
            guard text.count < 12, text.isEmpty || (weight ? Double(text)?.isFinite == true : Int(text) != nil) else { return }
            if weight { updated.w = text } else { updated.r = text }
            store.edit(updated, in: item, at: index)
        }
        return TextField(placeholder, text: value)
            .accessibilityLabel("\(item.displayName) set \(index+1) \(weight ? "weight in pounds" : "reps")")
            .multilineTextAlignment(.center).keyboardType(weight ? .decimalPad : .numberPad)
            .focused(field, equals: id).frame(maxWidth: .infinity, minHeight: 44)
            .background(Color.ink, in: RoundedRectangle(cornerRadius: 9))
            .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(field.wrappedValue == id ? Color.lime : .rule))
    }
}

private struct SwapSheet: View {
    let item: Exercise
    @EnvironmentObject var store: TrainingStore
    @Environment(\.dismiss) private var dismiss
    @State private var reason = "today"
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
                Section("Same muscle group") {
                    ForEach(item.alts ?? [], id: \.key) { choice in
                        Button {
                            Task {
                                await store.modify("/api/swap", ["from": item.key, "to": choice.key, "reason": reason])
                                dismiss()
                            }
                        } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(choice.name)
                                if let bench = choice.bench { Text(bench).font(.caption).foregroundStyle(Color.muted) }
                            }
                        }
                    }
                }
            }.disabled(store.busy)
            .navigationTitle("Swap exercise").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }.presentationDetents([.medium, .large])
    }
}

private struct RestBar: View {
    let end: Date
    let cancel, extend: () -> Void
    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { clock in
            let left = max(0, Int(ceil(end.timeIntervalSince(clock.date))))
            TrainingLine {
                Label(left > 0 ? "Rest  \(left)s" : "Rest complete", systemImage: "timer")
                    .font(.headline.monospacedDigit()).foregroundStyle(Color.lime)
            } trailing: {
                HStack(spacing: 18) {
                    Button("+15s", action: extend).frame(minHeight: 44)
                    Button(left > 0 ? "Skip" : "Done", action: cancel).frame(minHeight: 44)
                }
            }.padding(.horizontal, 18).padding(.vertical, 4)
                .background(.ultraThinMaterial)
                .sensoryFeedback(.success, trigger: left == 0) { _, complete in complete }
        }
    }
}

private struct IntervalTimer: View {
    let item: Exercise
    @EnvironmentObject var store: TrainingStore
    var body: some View {
        let work = item.work ?? 0
        let cycle = max(1, work + item.rest)
        let rounds = item.rounds ?? 1
        TimelineView(.periodic(from: .now, by: 1)) { clock in
            let total = cycle * rounds
            let running = store.timing.itemID == item.id && store.timing.intervalEnd != nil
            let seconds = total - Int(ceil(store.timing.remaining(for: item, now: clock.date)))
            let isRest = seconds % cycle >= work
            let left = (isRest ? cycle : work) - seconds % cycle
            let complete = seconds == total
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Round \(min(rounds, seconds / cycle + 1)) of \(rounds)").kicker()
                    Text(complete ? "Finished" : "\(isRest ? "Rest" : "Work")  \(left)s")
                        .font(.title3.monospacedDigit().bold())
                }
                Spacer()
                if !complete {
                    Button {
                        store.focusMovement(item)
                        store.timing.toggle(item)
                    } label: {
                        Image(systemName: !running ? "play.fill" : "pause.fill").frame(width: 44, height: 44)
                    }.accessibilityLabel(!running ? "Start intervals" : "Pause intervals")
                }
                Button { if store.timing.itemID == item.id { store.timing = .init() } } label: {
                    Image(systemName: "arrow.counterclockwise").frame(width: 44, height: 44)
                }.accessibilityLabel("Reset intervals")
            }.sensoryFeedback(.selection, trigger: isRest)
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
    let state: WorkoutAttributes.ContentState
    let bpm: Int?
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
                TimelineView(.periodic(from: .now, by: 1)) { tick in
                    let time = tick.date
                    if let end = state.restEnd, end > time {
                        clock("Rest", seconds: Int(ceil(end.timeIntervalSince(time))))
                    } else if state.isInterval {
                        let cycle = max(1, (item.work ?? 0) + item.rest)
                        let left = Int(ceil(store.timing.remaining(for: item, now: time)))
                        let elapsed = max(0, cycle * (item.rounds ?? 1) - left)
                        let phase = elapsed % cycle
                        let work = phase < (item.work ?? 0)
                        if left == 0 { Text("Intervals complete").foregroundStyle(Color.lime).font(.title2.bold()) }
                        else {
                            clock(state.intervalPaused ? "Paused" : work ? "Work" : "Rest",
                                  seconds: (work ? (item.work ?? 0) : cycle) - phase)
                        }
                    } else if let rows = store.live?.rows(for: item), let i = rows.firstIndex(where: { !$0.done }) {
                        let reps = (rows[i].r ?? "").isEmpty ? item.repRange : rows[i].r ?? ""
                        let weight = (rows[i].w ?? "").isEmpty ? item.suggest?.weight.weightText : rows[i].w
                        Text("Set \(i + 1) of \(item.rowCount)").kicker()
                        Text((weight.map { $0 + " lb  ×  " } ?? "") + reps + " reps")
                            .font(.title.bold().monospacedDigit()).foregroundStyle(Color.lime)
                    } else { Label("Movement complete", systemImage: "checkmark.circle.fill").font(.title2).foregroundStyle(Color.lime) }
                }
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
                VStack(alignment: .leading, spacing: 8) {
                    Text("Up next").kicker()
                    if let next = store.workout {
                        Text("\(next.title) · \(next.minutes) min").font(.title3.bold())
                        if let reason = result.next, !reason.isEmpty {
                            Text(reason).font(.subheadline).foregroundStyle(Color.muted)
                        }
                    } else if let next = result.next, !next.isEmpty {
                        Text(next).font(.headline)
                    } else if store.offline {
                        Text("Reconnect to see your next workout.").foregroundStyle(Color.muted)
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

import SwiftUI
import WatchKit

private let lime = Color(red: 0.799, green: 0.927, blue: 0.315)

@main struct LockInWatchApp: App {
    @StateObject private var link = WatchLink()
    @StateObject private var heart = HeartMonitor()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            WatchWorkout(link: link, heart: heart)
                .onAppear { link.start() }
                .onChange(of: phase) { _, state in if state == .active { link.start() } }
                .onChange(of: link.cue?.session) { _, _ in heart.stop() }
                .task(id: link.cue) { await link.cue?.playDeadlines() }
        }
    }
}

// Reconstruct interval phases from a single absolute deadline. No stream of
// one-second WC messages, and no clock drift if the watch display sleeps.
private extension WatchCue {
    func canToggle(at now: Date) -> Bool {
        guard isInterval, canComplete, pausedSeconds != 0 else { return false }
        return intervalEnd.map { $0 > now } ?? true
    }

    func phase(at now: Date) -> (label: String, seconds: Int)? {
        if let restEnd, restEnd > now { return ("Rest", Int(ceil(restEnd.timeIntervalSince(now)))) }
        guard isInterval, rounds > 0, work > 0 else { return nil }
        let stride = work + rest
        let duration = rounds * stride
        let left = pausedSeconds ?? intervalEnd?.timeIntervalSince(now) ?? Double(duration)
        guard left > 0 else { return ("Intervals done", 0) }
        let elapsed = max(0, duration - Int(ceil(left)))
        let offset = elapsed % stride
        let stage = offset < work ? "Work" : "Rest"
        let label = pausedSeconds != nil ? "Paused" : intervalEnd == nil ? "Ready" : stage
        return ("\(label) · \(elapsed / stride + 1)/\(rounds)", (offset < work ? work : stride) - offset)
    }

    @MainActor func playDeadlines() async {
        var cues: [(Date, WKHapticType)] = []
        if let end = restEnd { cues.append((end, .notification)) }
        if let end = intervalEnd, rounds > 0, work > 0 {
            let cycle = Double(work + rest)
            for round in 0..<rounds {
                let boundary = end.addingTimeInterval(-Double(rounds - round - 1) * cycle)
                if rest > 0 { cues.append((boundary.addingTimeInterval(-Double(rest)), .stop)) }
                cues.append((boundary, round + 1 == rounds ? .success : .start))
            }
        }
        for (deadline, haptic) in cues {
            let remaining = deadline.timeIntervalSinceNow
            guard remaining > 0 else { continue }
            do { try await Task.sleep(for: .seconds(remaining)) } catch { return }
            guard !Task.isCancelled else { return }
            if abs(deadline.timeIntervalSinceNow) < 3 { WKInterfaceDevice.current().play(haptic) }
        }
    }
}

private struct WatchWorkout: View {
    @ObservedObject var link: WatchLink
    @ObservedObject var heart: HeartMonitor
    @State private var confirmHealthSave = false

    var body: some View {
        ScrollView {
            VStack(spacing: 8) {
                if let cue = link.cue {
                    header(cue)
                    TimelineView(.periodic(from: .now, by: 1)) { timeline in
                        controls(cue, now: timeline.date)
                    }
                    if let message = link.message, link.connectionNotice == nil {
                        Text(message).font(.caption2).foregroundStyle(.secondary)
                    }
                    Divider()
                    healthStatus
                    monitor(cue)
                } else {
                    Image(systemName: "dumbbell.fill").font(.largeTitle).foregroundStyle(lime)
                    Text("Lock In").font(.title2.bold())
                    healthStatus
                    Text(link.connectionNotice ?? "Open a workout in Lock In on your iPhone.")
                        .font(.footnote).foregroundStyle(.secondary)
                    refresh
                }
            }
            .onChange(of: heart.collecting) { _, collecting in
                if !collecting { confirmHealthSave = false }
            }
            .confirmationDialog("Save to Health?", isPresented: $confirmHealthSave, titleVisibility: .visible) {
                Button("Save when finished") { heart.optInToSaving() }
                Button("Keep live only", role: .cancel) {}
            } message: {
                Text("Skip this if Tonal or another app saves the workout.")
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, 3)
        }
    }

    @ViewBuilder private var healthStatus: some View {
        if heart.saving { ProgressView("Saving to Health…") }
        if let notice = heart.notice { Text(notice).font(.caption2).foregroundStyle(.secondary) }
    }

    private var refresh: some View {
        Button { link.start() } label: {
            Label("Refresh", systemImage: "arrow.clockwise")
        }.disabled(link.busy)
    }

    private func header(_ cue: WatchCue) -> some View {
        VStack(spacing: 4) {
            HStack {
                Image(systemName: link.connected ? "dumbbell.fill" : "iphone.slash")
                    .foregroundStyle(link.connected ? lime : Color.orange)
                Text("\(cue.completed)/\(cue.total)").foregroundStyle(.secondary)
                    .accessibilityLabel("\(cue.completed) of \(cue.total) sets")
                Spacer()
                if link.busy { ProgressView().controlSize(.mini) }
                if heart.active {
                    Image(systemName: "heart.fill").foregroundStyle(.pink)
                    Text(heart.bpm.map(String.init) ?? "–")
                        .accessibilityLabel(heart.bpm.map { "\($0) beats per minute" } ?? "Awaiting heart rate")
                }
            }
            .font(.footnote.weight(.semibold)).monospacedDigit()
            ProgressView(value: Double(cue.completed), total: Double(max(1, cue.total)))
                .progressViewStyle(.linear).tint(lime)
            Text(cue.exercise).font(.headline).minimumScaleFactor(0.82).lineLimit(2)
            if link.connectionNotice == nil, !cue.isInterval, let set = cue.nextSet {
                Text("Set \(set)/\(cue.sets) · \(cue.repRange) reps")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder private func controls(_ cue: WatchCue, now: Date) -> some View {
        let resting = cue.restEnd.map { $0 > now } ?? false
        let running = cue.intervalEnd.map { $0 > now } ?? false
        VStack(spacing: 6) {
            if let phase = cue.phase(at: now) {
                HStack(alignment: .firstTextBaseline) {
                    Text(phase.label).font(.caption.weight(.semibold))
                    if phase.seconds > 0 {
                        Text(String(format: "%d:%02d", phase.seconds / 60, phase.seconds % 60))
                            .font(.title2.bold()).monospacedDigit()
                    }
                }.foregroundStyle(lime).minimumScaleFactor(0.82)
            }
            if let notice = link.connectionNotice {
                Text(notice).font(.caption2)
                refresh
            } else if cue.token.isEmpty {
                Text("Review in Lock In on iPhone.").font(.footnote)
            } else if resting {
                HStack(spacing: 6) {
                    Button("Skip") { link.send(.skipRest) }.tint(lime).accessibilityLabel("End rest")
                    Button("+15s") { link.send(.extendRest) }.accessibilityLabel("Add 15 seconds")
                }
            } else {
                if cue.canToggle(at: now) {
                    Button {
                        link.send(.toggleInterval)
                    } label: {
                        Label(running ? "Pause" : cue.pausedSeconds != nil ? "Resume" : "Start Aero",
                              systemImage: running ? "pause.fill" : "play.fill")
                    }.tint(lime)
                }
                if cue.canComplete {
                    Button {
                        link.send(.completeSet)
                    } label: {
                        Label(cue.isInterval ? "Mark done" : "Check set", systemImage: "checkmark")
                    }.tint(cue.isInterval && running ? Color.secondary : lime)
                    if !cue.isInterval {
                        Text("Uses iPhone set values").font(.caption2).foregroundStyle(.secondary)
                    }
                }
                if cue.hasNext && !running {
                    Button { link.send(.nextMove) } label: {
                        Label("Next move", systemImage: "forward.end.fill")
                    }
                } else if !cue.canComplete && !cue.hasNext {
                    Text("Finish logging on iPhone.").font(.footnote)
                }
            }
        }.disabled(link.busy)
    }

    @ViewBuilder private func monitor(_ cue: WatchCue) -> some View {
        if heart.willSave {
            Text("Health recording on. Saves when this workout ends.").font(.caption2)
            Button("Save & stop") { heart.stop() }.tint(Color.pink)
            Button("Discard & stop", role: .destructive) { heart.stop(discard: true) }
        } else if heart.active {
            Button("Stop heart rate") { heart.stop() }.tint(Color.pink)
            if heart.collecting {
                Button("Save to Health") { confirmHealthSave = true }
                Text("Live only unless you choose to save this workout.").font(.caption2).foregroundStyle(.secondary)
            }
        } else if !heart.saving {
            Button {
                Task { await heart.start(for: cue, link: link) }
            } label: {
                Label("Heart rate", systemImage: "heart.fill")
            }.tint(Color.pink).disabled(!link.canAct)
            Text("Show live BPM here and on iPhone. Saving to Health is optional.")
                .font(.caption2).foregroundStyle(.secondary)
        }
    }
}

import ActivityKit
import SwiftUI
import WidgetKit

private let workoutURL = URL(string: "lockin://workout")
private let lime = Color(red: 0.799, green: 0.927, blue: 0.315)
private let ink = Color(red: 0.059, green: 0.059, blue: 0.069)

@main
struct LockInWidgets: WidgetBundle {
    var body: some Widget {
        LockInToday()
        LockInLive()
    }
}

struct LockInLive: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WorkoutAttributes.self) { context in
            let workout = LiveWorkout(context)
            ActivityBanner(workout: workout)
                .activityBackgroundTint(ink)
                .activitySystemActionForegroundColor(.white)
                .widgetURL(workoutURL)
        } dynamicIsland: { context in
            let workout = LiveWorkout(context)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Wordmark().font(.subheadline.bold()).foregroundStyle(lime)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(workout.progressText).font(.subheadline.bold()).monospacedDigit()
                        .foregroundStyle(lime).accessibilityLabel(workout.progressLabel)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(spacing: 8) {
                        WorkoutDetails(workout: workout)
                        LiveControls(workout: workout)
                    }
                    .padding(.top, 4)
                }
            } compactLeading: {
                ProgressMark(workout: workout)
            } compactTrailing: {
                WorkoutClock(clock: workout.clock, compact: true)
            } minimal: {
                ProgressMark(workout: workout)
            }
            .widgetURL(workoutURL)
            .keylineTint(lime)
        }
    }
}

private struct LiveWorkout {
    let exercise: String
    let completed: Int
    let total: Int
    let clock: WorkoutTime
    let token: String
    let primary: WorkoutButton?
    let secondary: WorkoutButton?

    init(_ context: ActivityViewContext<WorkoutAttributes>) {
        let state = context.state
        exercise = state.exercise.isEmpty ? "Workout" : state.exercise
        total = max(0, state.total)
        completed = min(total, max(0, state.completed))
        let now = Date()
        clock = WorkoutTime(state: state, started: context.attributes.started, stale: context.isStale, now: now)
        token = state.token
        let buttons = WorkoutButton.actions(for: state, clock: clock, now: now, stale: context.isStale)
        primary = buttons.first
        secondary = buttons.dropFirst().first
    }

    var fraction: Double { total > 0 ? Double(completed) / Double(total) : 0 }
    var progressText: String { total > 0 ? "\(completed) / \(total)" : "" }
    var progressLabel: String { total > 0 ? "\(completed) of \(total) complete" : "Workout in progress" }
}

private enum WorkoutButton {
    case addTime, skip, resume, pause, start, finishInterval, complete, next

    static func actions(for state: WorkoutAttributes.ContentState, clock: WorkoutTime,
                        now: Date, stale: Bool) -> [Self] {
        guard !state.token.isEmpty else { return [] }
        if stale {
            // A countdown's deadline is its stale date. Keep the next action
            // available briefly on completion, but never enable old controls.
            guard let end = state.intervalEnd ?? state.restEnd, end <= now,
                  now.timeIntervalSince(end) < 10 * 60 else { return [] }
        }
        switch clock {
        case .countdown(_, false): return [.skip, .addTime]
        case .countdown(_, true): return [.pause]
        case .paused: return [.resume]
        case .stale: return []
        case .complete, .elapsed:
            guard state.canComplete else { return state.hasNext ? [.next] : [] }
            if state.isInterval { return state.intervalEnd == nil && state.pausedSeconds != 0 ? [.start] : [.finishInterval] }
            return [.complete]
        }
    }

    var spec: (action: String, label: String, icon: String) {
        switch self {
        case .addTime: ("extendRest", "+15s", "plus.circle")
        case .skip: ("skipRest", "Skip rest", "forward.end.fill")
        case .resume: ("toggleInterval", "Resume", "play.fill")
        case .pause: ("toggleInterval", "Pause", "pause.fill")
        case .start: ("toggleInterval", "Start intervals", "play.fill")
        case .finishInterval: ("completeSet", "Complete intervals", "checkmark")
        case .complete: ("completeSet", "Complete set", "checkmark")
        case .next: ("nextMove", "Next move", "arrow.right")
        }
    }
}

private struct ActivityBanner: View {
    let workout: LiveWorkout
    var body: some View {
        ViewThatFits(in: .horizontal) {
            // Wider presentations have room to keep actions beside the timer.
            HStack(spacing: 20) {
                details
                if workout.primary != nil || workout.token.isEmpty {
                    LiveControls(workout: workout).frame(width: workout.secondary == nil ? 172 : 216)
                }
            }
            .frame(minWidth: 525)
            VStack(spacing: 9) {
                details
                LiveControls(workout: workout)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 11)
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Wordmark()
                Spacer()
                Text(workout.progressText).monospacedDigit()
                    .accessibilityLabel(workout.progressLabel)
            }
            .font(.subheadline.bold())
            .foregroundStyle(lime)
            WorkoutDetails(workout: workout)
        }
    }
}

private struct LiveControls: View {
    let workout: LiveWorkout
    var body: some View {
        if workout.token.isEmpty {
            Label("Review in Lock In", systemImage: "pencil.circle")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(lime)
        } else if let action = workout.primary {
            HStack(spacing: 8) {
                if let secondary = workout.secondary { control(secondary, primary: false) }
                control(action, primary: true)
            }
        }
    }

    private func control(_ button: WorkoutButton, primary: Bool) -> some View {
        let spec = button.spec
        return Button(intent: WorkoutActionIntent(action: spec.action, token: workout.token)) {
            HStack(spacing: 5) {
                Image(systemName: spec.icon)
                Text(spec.label).lineLimit(1).minimumScaleFactor(0.72)
            }
            .font(.subheadline.bold())
            .foregroundStyle(primary ? ink : lime)
            .frame(maxWidth: .infinity, minHeight: 40)
            .background(primary ? lime : lime.opacity(0.15), in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(button == .addTime ? "Add 15 seconds to rest" : spec.label)
    }
}

private enum WorkoutTime {
    case elapsed(Date)
    case countdown(end: Date, interval: Bool)
    case complete(interval: Bool)
    case paused
    case stale

    init(state: WorkoutAttributes.ContentState, started: Date, stale: Bool, now: Date = .now) {
        if state.isInterval && state.pausedSeconds == 0 {
            self = .complete(interval: true)
        } else if state.intervalPaused {
            self = .paused
        } else if let end = state.intervalEnd ?? state.restEnd {
            let interval = state.intervalEnd != nil
            if end <= now { self = .complete(interval: interval) }
            else if stale { self = .stale }
            else { self = .countdown(end: end, interval: interval) }
        } else if stale || started > now {
            self = .stale
        } else {
            self = .elapsed(started)
        }
    }

    var label: String {
        switch self {
        case .elapsed: "Elapsed"
        case .countdown(_, let interval): interval ? "Intervals" : "Rest"
        case .complete(let interval): interval ? "Intervals done" : "Rest done"
        case .paused: "Intervals"
        case .stale: "Out of date"
        }
    }

    var spokenStatus: String {
        switch self {
        case .elapsed: "Workout active"
        case .paused: "Intervals paused"
        case .stale: "Open the app to update"
        default: label
        }
    }

    var symbol: String {
        switch self {
        case .elapsed: "dumbbell.fill"
        case .countdown(_, let interval): interval ? "waveform.path.ecg" : "timer"
        case .complete: "checkmark"
        case .paused: "pause.fill"
        case .stale: "clock.arrow.circlepath"
        }
    }
}

private struct Wordmark: View {
    var body: some View {
        Label("LOCK IN", systemImage: "dumbbell.fill")
            .labelStyle(.titleAndIcon).lineLimit(1).minimumScaleFactor(0.8)
            .accessibilityLabel("Lock In")
    }
}

private struct WorkoutDetails: View {
    let workout: LiveWorkout

    var body: some View {
        VStack(spacing: 6) {
            HStack(alignment: .center, spacing: 12) {
                Text(workout.exercise)
                    .font(.headline).foregroundStyle(.white)
                    .lineLimit(2).minimumScaleFactor(0.85)
                    .frame(maxWidth: .infinity, alignment: .leading)
                VStack(alignment: .trailing, spacing: 2) {
                    Text(workout.clock.label)
                        .font(.caption.weight(.medium)).foregroundStyle(.white.opacity(0.75))
                        .lineLimit(1).minimumScaleFactor(0.8)
                    WorkoutClock(clock: workout.clock, compact: false)
                }
                .accessibilityElement(children: .combine)
                .layoutPriority(1)
            }
            if workout.total > 0 {
                GeometryReader { proxy in
                    ZStack(alignment: .leading) {
                        Capsule().fill(.white.opacity(0.18))
                        Capsule().fill(lime).frame(width: proxy.size.width * workout.fraction)
                    }
                }.frame(height: 4).accessibilityHidden(true)
            }
        }
    }
}

private struct WorkoutClock: View {
    let clock: WorkoutTime
    let compact: Bool

    var body: some View {
        value
            .font(.system(compact ? .caption : .title2, design: .rounded, weight: .bold))
            .monospacedDigit().multilineTextAlignment(.trailing)
            .lineLimit(1).minimumScaleFactor(0.68)
            .foregroundStyle(lime)
            .frame(width: compact ? 54 : 108, alignment: .trailing)
    }

    @ViewBuilder private var value: some View {
        switch clock {
        case .countdown(let end, _):
            // A bounded system timer stays at zero even while the app is suspended.
            Text(timerInterval: min(Date.now, end)...end, countsDown: true)
        case .elapsed(let start):
            Text(timerInterval: start...Date.distantFuture, countsDown: false)
        case .complete:
            Text("0:00")
        case .paused:
            Text("Paused")
        case .stale:
            Text("Open app")
        }
    }
}

private struct ProgressMark: View {
    let workout: LiveWorkout

    var body: some View {
        ZStack {
            Circle().stroke(.white.opacity(0.25), lineWidth: 2)
            Circle().trim(from: 0, to: workout.fraction)
                .stroke(lime, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                .rotationEffect(.degrees(-90))
            Image(systemName: workout.clock.symbol)
                .font(.system(size: 10, weight: .bold)).foregroundStyle(lime)
        }
        .frame(width: 21, height: 21)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Lock In, \(workout.exercise), \(workout.progressLabel), \(workout.clock.spokenStatus)")
    }
}

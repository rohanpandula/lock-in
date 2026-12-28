import Foundation
#if canImport(ActivityKit) && os(iOS)
import ActivityKit
#endif

@MainActor final class WorkoutActivity {
    typealias Snapshot = WorkoutAttributes.ContentState
    private(set) var lastError: String?
    #if canImport(ActivityKit) && os(iOS)
    private typealias Workout = Activity<WorkoutAttributes>
    private var current: Workout?
    private var queue: Task<Void, Never>?

    private func content(_ state: Snapshot) -> ActivityContent<Snapshot> {
        let expiry = state.intervalEnd ?? state.restEnd ?? Date().addingTimeInterval(2 * 3600)
        return ActivityContent(state: state, staleDate: expiry)
    }

    // Re-showing the activity must preserve the workout's original start time.
    func start(key: String, started: Date, state: Snapshot) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else {
            lastError = "Live Activities are off in iOS settings."
            return
        }
        if current?.attributes.session == key, current?.activityState == .active || current?.activityState == .stale {
            update(state)
            return
        }
        end()
        do {
            current = try Workout.request(attributes: WorkoutAttributes(started: started, session: key, userInitiated: true),
                                          content: content(state), pushType: nil)
            lastError = nil
        } catch {
            lastError = "Live Activity unavailable. You can keep training in the app."
        }
    }

    func restore(key: String) -> (WorkoutAttributes, Snapshot)? {
        let available = Workout.activities.filter { $0.activityState == .active || $0.activityState == .stale }
        current = available.filter {
            $0.attributes.session == key && $0.attributes.canResume($0.content.state)
        }.max { $0.attributes.started < $1.attributes.started }
        for other in available where other.id != current?.id {
            Task { await other.end(nil, dismissalPolicy: .immediate) }
        }
        return current.map { ($0.attributes, $0.content.state) }
    }

    func update(_ state: Snapshot) {
        guard let target = current else { return }
        let previous = queue
        queue = Task { [weak self] in
            await previous?.value
            guard let self, self.current?.id == target.id, !Task.isCancelled,
                  target.activityState == .active || target.activityState == .stale else { return }
            if target.content.state != state {
                await target.update(self.content(state))
            }
        }
    }

    func flush() async { await queue?.value }

    func end() {
        let previous = queue
        queue = nil
        let target = current
        current = nil
        lastError = nil
        guard let target else { return }
        Task {
            await previous?.value
            await target.end(nil, dismissalPolicy: .immediate)
        }
    }

    func endAll() {
        let ending = current?.id
        end()
        for other in Workout.activities where other.id != ending {
            Task { await other.end(nil, dismissalPolicy: .immediate) }
        }
    }
    #else
    // The Swift CLI tests exercise the store on macOS, without ActivityKit.
    func start(key: String, started: Date, state: Snapshot) {}
    func update(_ state: Snapshot) {}
    var interrupted: (WorkoutAttributes, Snapshot)?
    func restore(key: String) -> (WorkoutAttributes, Snapshot)? {
        guard let interrupted, interrupted.0.session == key, interrupted.0.canResume(interrupted.1) else { return nil }
        return interrupted
    }
    func end() {}
    func endAll() {}
    #endif
}

extension TrainingStore {
    var sessionKey: String? {
        guard let workout, let live else { return nil }
        return "\(live.day)/\(workout.plan.query)"
    }

    var activitySnapshot: WorkoutAttributes.ContentState? {
        guard let workout, let live, tracking, workout.blocks.indices.contains(activeBlock) else { return nil }
        let items = workout.blocks[activeBlock].items
        guard let first = items.first else { return nil }
        // A rest is shared across movements. Only an interval owns its timer.
        let timed = timing.restEnd == nil ? timing.itemID.flatMap { id in workout.exercises.first { $0.id == id } } : nil
        let exercise = timed ?? (items.indices.contains(activeMovement) ? items[activeMovement] : first)
        let block = workout.blocks.firstIndex { $0.items.contains { $0.id == exercise.id } } ?? activeBlock
        let movement = workout.blocks[block].items.firstIndex { $0.id == exercise.id } ?? 0
        let paused = timing.restEnd == nil ? timing.pause(for: exercise.id) : nil
        var other: [Int: TimeInterval] = [:]
        if let saved = timing.suspended {
            for (index, item) in workout.exercises.enumerated() where item.aero == true {
                if item.id != exercise.id || paused == nil { other[index] = saved[item.id] }
            }
        }
        return .init(exercise: exercise.name, completed: live.checked, total: live.setCount(in: workout),
                     restEnd: timing.restEnd, intervalEnd: timing.intervalEnd,
                     intervalPaused: (paused ?? 0) > 0, block: block,
                     movement: movement, pausedSeconds: paused,
                     // The command handler refuses edits and conflicts. Keep the
                     // clock visible while telling both surfaces to withhold taps.
                     token: editing || conflict || pendingSwap != nil ? "" : actionToken(for: exercise, in: live),
                     isInterval: exercise.aero == true,
                     canComplete: live.rows(for: exercise).contains(where: { !$0.done }),
                     hasNext: nextMovement(after: exercise) != nil,
                     suspendedIntervals: other.isEmpty ? nil : other)
    }

    func focusBlock(_ index: Int) {
        guard let workout, workout.blocks.indices.contains(index) else { return }
        if !tracking || index != activeBlock {
            activeBlock = index
            let block = workout.blocks[index]
            let pending = live.flatMap { block.pending(in: $0) }
            activeMovement = block.items.firstIndex { $0.id == pending?.id } ?? 0
        }
        let now = Date()
        if let end = timing.restEnd, end <= now {
            timing.stopClock()
        } else if let owner = timing.itemID, !workout.blocks[index].items.contains(where: { $0.id == owner }),
                  timing.pausedSeconds != nil || (timing.intervalEnd.map { $0 <= now } ?? false) {
            // A running block keeps the timer. Paused and elapsed blocks keep
            // their own remainder while controls follow the selection.
            timing.suspend(now: now)
        }
    }

    func focusMovement(_ item: Exercise) {
        guard let workout, let block = workout.blocks.firstIndex(where: { $0.items.contains { $0.id == item.id } }) else { return }
        focusBlock(block)
        activeMovement = workout.blocks[block].items.firstIndex { $0.id == item.id } ?? 0
    }

    // Only an explicit Start or Resume button may begin a session. Browsing a
    // block, following a link and presenting the editor never start the clock.
    func startTracking(_ index: Int, now: Date = .now) {
        guard paired, idleHandoff == nil, live != nil, let workout, workout.blocks.indices.contains(index),
              !workout.blocks[index].items.isEmpty else { return }
        focusBlock(index)
        guard !tracking else { return }
        workoutStartedAt = now
        showActivity()
    }

    func hideActivity() {
        activity.endAll()
        displayingActivity = false
        activityMessage = nil
    }

    func showActivity() {
        guard allowActivity, let started = workoutStartedAt, let key = sessionKey, let state = activitySnapshot else { return }
        activity.start(key: key, started: started, state: state)
        activityMessage = activity.lastError
        displayingActivity = activityMessage == nil
    }

    func restoreTracking() {
        guard !tracking, let key = sessionKey, let workout else { return }
        guard allowActivity, idleHandoff == nil else { activity.endAll(); return }
        guard let (attributes, state) = activity.restore(key: key) else { return }
        guard workout.blocks.indices.contains(state.block),
              workout.blocks[state.block].items.indices.contains(state.movement),
              workout.blocks[state.block].items[state.movement].name == state.exercise,
              !(live?.plan == nil && state.completed > 0) else { activity.end(); return }
        workoutStartedAt = attributes.started
        displayingActivity = true
        activeBlock = state.block
        activeMovement = state.movement
        let block = workout.blocks[state.block]
        let item = block.items[state.movement]
        var saved: [String: TimeInterval] = [:]
        if let intervals = state.suspendedIntervals, let live {
            for (index, move) in workout.exercises.enumerated() where move.aero == true {
                if let seconds = intervals[index], seconds >= 0,
                   live.rows(for: move).contains(where: { !$0.done }) {
                    saved[move.id] = seconds
                }
            }
        }
        let suspended = saved.isEmpty ? nil : saved
        if let live {
            // The app may have been closed while another screen checked a set.
            // Preserve an unfinished interval even if a different block changed.
            let open = live.rows(for: item).contains { !$0.done }
            let changed = state.completed != live.checked
            if (!open && state.canComplete) || (changed && !(open && item.aero == true)) {
                timing = WorkoutTiming(suspended: suspended)
                if let pending = block.pending(in: live) ?? workout.nextMovement(after: item, in: live) {
                    focusMovement(pending)
                }
                return
            }
        }
        let timed = state.restEnd != nil || state.intervalEnd != nil || state.pausedSeconds != nil
        timing = WorkoutTiming(restEnd: state.restEnd, intervalEnd: state.intervalEnd,
                               pausedSeconds: state.pausedSeconds, itemID: timed ? item.id : nil,
                               suspended: suspended)
    }

    func stopActivity() {
        hideActivity()
        workoutStartedAt = nil
    }

    func finishTracking() {
        stopActivity()
        timing = .init()
        activeBlock = 0
        activeMovement = 0
        resumeWorkout = false
    }

    func setLiveActivity(_ enabled: Bool) {
        allowActivity = enabled
        UserDefaults.standard.set(enabled, forKey: "workoutLiveActivity")
        activityMessage = nil
        if enabled { showActivity() }
        else { hideActivity() }
    }
}

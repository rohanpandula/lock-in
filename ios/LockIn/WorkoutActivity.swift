import Foundation
#if canImport(ActivityKit) && os(iOS)
import ActivityKit
#endif

// Use absolute deadlines so that closing the phone, locking it or suspending the
// app doesn't pause the clock. One exercise can have a running timer at a time.
struct WorkoutTiming: Equatable {
    var restEnd: Date?
    var intervalEnd: Date?
    var pausedSeconds: TimeInterval?
    var itemID: String?

    mutating func rest(_ seconds: Int, for item: Exercise, now: Date = .now) {
        self = WorkoutTiming(restEnd: now.addingTimeInterval(TimeInterval(seconds)), itemID: item.id)
    }

    func remaining(for item: Exercise, now: Date) -> TimeInterval {
        let duration = TimeInterval((item.rounds ?? 1) * ((item.work ?? 0) + item.rest))
        guard itemID == item.id else { return duration }
        return min(duration, max(0, pausedSeconds ?? intervalEnd?.timeIntervalSince(now) ?? duration))
    }

    mutating func toggle(_ item: Exercise, now: Date = .now) {
        let left = remaining(for: item, now: now)
        guard left > 0 else { return }
        if intervalEnd != nil && itemID == item.id {
            self = WorkoutTiming(pausedSeconds: left, itemID: item.id)
        } else {
            self = WorkoutTiming(intervalEnd: now.addingTimeInterval(left), itemID: item.id)
        }
    }
}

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
    func restore(key: String) -> (WorkoutAttributes, Snapshot)? { nil }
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
        return .init(exercise: exercise.name, completed: live.checked, total: workout.count,
                     restEnd: timing.restEnd, intervalEnd: timing.intervalEnd,
                     intervalPaused: timing.pausedSeconds != nil, block: block,
                     movement: movement, pausedSeconds: timing.pausedSeconds,
                     token: actionToken(for: exercise, in: live), isInterval: exercise.aero == true,
                     canComplete: live.rows(for: exercise).contains(where: { !$0.done }),
                     hasNext: nextMovement(after: exercise) != nil)
    }

    func focusBlock(_ index: Int) {
        guard let workout, workout.blocks.indices.contains(index) else { return }
        if !tracking || index != activeBlock {
            activeBlock = index
            let block = workout.blocks[index]
            let pending = live.flatMap { block.pending(in: $0) }
            activeMovement = block.items.firstIndex { $0.id == pending?.id } ?? 0
        }
        if let end = timing.restEnd ?? timing.intervalEnd, end <= Date() {
            timing = .init()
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
        let item = workout.blocks[state.block].items[state.movement]
        let timed = state.restEnd != nil || state.intervalEnd != nil || state.pausedSeconds != nil
        timing = WorkoutTiming(restEnd: state.restEnd, intervalEnd: state.intervalEnd,
                               pausedSeconds: state.pausedSeconds, itemID: timed ? item.id : nil)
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

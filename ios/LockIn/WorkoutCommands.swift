import CryptoKit
import Foundation

extension TrainingStore {
    // Only an opaque revision fingerprint is visible to the extension. It has
    // no authentication value. A stale tap cannot select a different set.
    func actionToken(for item: Exercise, in live: LiveWorkout) -> String {
        let deadline = (timing.restEnd ?? timing.intervalEnd)?.timeIntervalSince1970 ?? 0
        // A stored zero is finished. Reset clears it and must retire that command.
        let paused = timing.pause(for: item.id)
        let phase = [deadline, paused == 0 ? -1 : paused ?? 0].map { String(Int64(($0 * 1000).rounded())) }
        let started = Int64(((workoutStartedAt?.timeIntervalSince1970 ?? 0) * 1000).rounded())
        let identity = [sessionKey ?? "", String(started), item.id, String(live.revision), String(live.checked),
                        String(live.rows(for: item).firstIndex(where: { !$0.done }) ?? -1)] + phase
        return SHA256.hash(data: Data(identity.joined(separator: "|").utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
    }

    func nextMovement(after item: Exercise) -> Exercise? {
        guard let live else { return nil }
        return workout?.nextMovement(after: item, in: live)
    }

    func activeCommandTarget() async throws -> (WorkoutAttributes.ContentState, Exercise) {
        guard paired else { throw TrainingIssue("Unlock your device and open Lock In to reconnect.") }
        if workout == nil { await activate() }
        guard !busy, !editing, !conflict, !saving, tracking, let workout, let state = activitySnapshot else {
            throw TrainingIssue("Start or resume your workout in Lock In and finish any edits first.")
        }
        return (state, workout.blocks[state.block].items[state.movement])
    }

    func addRestTime(_ seconds: Int) {
        guard let end = timing.restEnd, (1...300).contains(seconds) else { return }
        let before = activitySnapshot?.token
        timing.restEnd = max(end, Date()).addingTimeInterval(Double(seconds))
        if let before, !before.isEmpty, let after = activitySnapshot?.token, !after.isEmpty {
            extendedRest = (before, after)
        }
    }

    @discardableResult
    func performWorkoutAction(_ action: String, token: String, reps: Int? = nil,
                              pounds: Double? = nil, seconds: Int = 15) async throws -> String {
        let (state, item) = try await activeCommandTarget()
        // ActivityKit can deliver Skip from the frame visible just before +15.
        // Permit only that transition. A new set, rest, or edit expires it.
        let sameRest = action == "skipRest" && extendedRest?.before == token && extendedRest?.after == state.token
        guard !token.isEmpty, (token == state.token || sameRest), state.token == activitySnapshot?.token,
              !editing, !busy, !conflict, !saving, let live else {
            throw TrainingIssue("The exercise changed. Check the current set and try again.")
        }
        var result: String
        switch action {
        case "extendRest":
            guard let end = timing.restEnd, (1...300).contains(seconds),
                  end.timeIntervalSinceNow < 900 else { throw TrainingIssue("Start a rest first. Add up to five minutes at once.") }
            addRestTime(seconds)
            result = "Added \(seconds) seconds."
        case "skipRest":
            guard timing.restEnd != nil else { throw TrainingIssue("There’s no rest to skip.") }
            timing.stopClock()
            result = "Rest ended."
        case "toggleInterval":
            guard state.isInterval, timing.remaining(for: item, now: .now) > 0 else {
                throw TrainingIssue("No interval available. Check the current exercise.")
            }
            timing.toggle(item)
            result = timing.intervalEnd == nil ? "Paused." : "Intervals running."
        case "nextMove":
            guard let next = nextMovement(after: item) else { throw TrainingIssue("No other unfinished exercises.") }
            timing.suspend()
            focusMovement(next)
            result = "Next up, \(next.name)."
        case "completeSet":
            let rows = live.rows(for: item)
            guard let index = rows.firstIndex(where: { !$0.done }), state.canComplete else {
                throw TrainingIssue("This exercise is complete. Choose your next movement.")
            }
            var row = rows[index]
            if state.isInterval {
                guard reps == nil, pounds == nil else { throw TrainingIssue("Choose a lift before logging reps.") }
                result = "\(item.name) checked."
            } else {
                if let reps { row.r = String(reps) }
                else if (row.r ?? "").isEmpty { row.r = item.reps?.last.map(String.init) }
                if let pounds {
                    guard workout?.isBodyweight != true else { throw TrainingIssue("This is a bodyweight exercise. Check the reps in Lock In.") }
                    guard pounds.isFinite, (0...1000).contains(pounds) else { throw TrainingIssue("Check the weight in pounds.") }
                    row.w = pounds.weightText
                } else if (row.w ?? "").isEmpty { row.w = item.suggest?.weight.weightText ?? "" }
                guard let count = Int(row.r ?? ""), (1...500).contains(count),
                      row.w?.isEmpty != false || Double(row.w ?? "").map({ (0...1000).contains($0) }) == true else {
                    throw TrainingIssue("Enter valid reps and weight in Lock In.")
                }
                result = "Checked set \(index + 1) of \(item.name), \(count) reps."
            }
            row.done = true
            edit(row, in: item, at: index)
            if let current = activitySnapshot {
                if current.completed == current.total { result += " All done. Finish in Lock In." }
                else if current.restEnd != nil { result += " Rest \(item.rest) seconds. Next up, \(current.exercise)." }
                else { result += " Next up, \(current.exercise)." }
            }
            await save()
            guard paired else { throw TrainingIssue("Reconnect and review the saved draft in Lock In.") }
        default:
            throw TrainingIssue("Unknown workout action.")
        }
        #if os(iOS)
        if let current = activitySnapshot, allowActivity { activity.update(current) }
        WatchBridge.shared.update(self)
        await RestAlerts.shared.setDeadline(timing.restEnd)
        await activity.flush()
        #endif
        if conflict { throw TrainingIssue("Another device made a change. Review the draft in Lock In.") }
        return dirty ? "\(result) Waiting to sync." : result
    }
}

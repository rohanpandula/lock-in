import Foundation
#if canImport(ActivityKit) && os(iOS)
import ActivityKit
#endif

// Only a server day, the plan identity and public exercise names leave the app.
// Never include notes, user-named variations, health readings, loads or tokens.
struct WorkoutAttributes: Codable {
    let started: Date
    let session: String
    // Older builds also created activities when an exercise was just opened.
    var userInitiated: Bool?

    func canResume(_ state: ContentState) -> Bool {
        userInitiated ?? (state.completed > 0 || state.restEnd != nil ||
                          state.intervalEnd != nil || state.pausedSeconds != nil)
    }

    struct ContentState: Codable, Hashable {
        let exercise: String
        let completed: Int
        let total: Int
        let restEnd: Date?
        let intervalEnd: Date?
        let intervalPaused: Bool
        let block: Int
        let movement: Int
        let pausedSeconds: TimeInterval?
        var token: String = ""
        var isInterval: Bool = false
        var canComplete: Bool = false
        var hasNext: Bool = false
        // Paused durations use plan positions only. No custom exercise labels.
        var suspendedIntervals: [Int: TimeInterval]?

        enum CodingKeys: String, CodingKey {
            case exercise, completed, total, restEnd, intervalEnd, intervalPaused, block, movement, pausedSeconds
            case token = "actionRevision", isInterval, canComplete, hasNext, suspendedIntervals
        }
    }
}

#if canImport(ActivityKit) && os(iOS)
extension WorkoutAttributes: ActivityAttributes {}
#endif

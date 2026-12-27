import AppIntents
import Foundation

struct LogLiftIntent: AppIntent {
    static var title: LocalizedStringResource = "Log a set"
    static var description = IntentDescription("Enter reps for the current movement and pounds for weighted lifts. Review sets before finishing your session.")
    static var authenticationPolicy: IntentAuthenticationPolicy { .requiresLocalDeviceAuthentication }
    @Parameter(title: "Reps", requestValueDialog: "How many reps?") var reps: Int
    @Parameter(title: "Pounds", requestValueDialog: "How many pounds?") var pounds: Double?

    static var parameterSummary: some ParameterSummary {
        Summary("Log \(\.$reps) reps") { \.$pounds }
    }

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard (1...500).contains(reps) else { throw TrainingIssue("Use 1 to 500 reps.") }
        let store = TrainingStore.shared
        let (state, item) = try await store.activeCommandTarget()
        guard state.canComplete, !state.isInterval else { throw TrainingIssue("Choose an unfinished lift in Lock In.") }
        let weight: Double?
        let prompt: IntentDialog
        if store.workout?.isBodyweight == true {
            guard pounds == nil || pounds == 0 else { throw TrainingIssue("This exercise uses bodyweight. Log just the reps.") }
            weight = nil
            prompt = "Check \(reps) reps for \(item.name)?"
        } else {
            let load: Double
            if let pounds { load = pounds }
            else { load = try await $pounds.requestValue("How many pounds?") }
            guard load.isFinite, (0...1000).contains(load) else { throw TrainingIssue("Use 0 to 1,000 pounds.") }
            weight = load
            prompt = "Check \(reps) reps at \(load.weightText) pounds for \(item.name)?"
        }
        if #available(iOS 18, *) {
            try await requestConfirmation(dialog: prompt)
        } else {
            guard try await $reps.requestConfirmation(for: reps, dialog: prompt) else { throw CancellationError() }
        }
        let message = try await store.performWorkoutAction("completeSet", token: state.token, reps: reps, pounds: weight)
        return .result(dialog: "\(message)")
    }

}

struct PreviousSetIntent: AppIntent {
    static var title: LocalizedStringResource = "Last workout weights"
    static var authenticationPolicy: IntentAuthenticationPolicy { .requiresLocalDeviceAuthentication }
    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let (_, item) = try await TrainingStore.shared.activeCommandTarget()
        guard let sets = item.previous?.sets, !sets.isEmpty else {
            return .result(dialog: "There are no previous sets for \(item.name).")
        }
        let previous = sets.map(\.spoken).joined(separator: ", ")
        return .result(dialog: "Last time for \(item.name), \(previous).")
    }
}

struct MoreRestIntent: AppIntent {
    static var title: LocalizedStringResource = "Extend my rest"
    @Parameter(title: "Seconds", default: 30) var seconds: Int
    static var parameterSummary: some ParameterSummary {
        Summary("Extend rest by \(\.$seconds) seconds")
    }
    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let (state, _) = try await TrainingStore.shared.activeCommandTarget()
        let message = try await TrainingStore.shared.performWorkoutAction("extendRest", token: state.token, seconds: seconds)
        return .result(dialog: "\(message)")
    }
}

struct SkipRestIntent: AppIntent {
    static var title: LocalizedStringResource = "End my rest"
    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let (state, _) = try await TrainingStore.shared.activeCommandTarget()
        let message = try await TrainingStore.shared.performWorkoutAction("skipRest", token: state.token)
        return .result(dialog: "\(message)")
    }
}

struct NextMoveIntent: AppIntent {
    static var title: LocalizedStringResource = "Next exercise"
    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let (state, _) = try await TrainingStore.shared.activeCommandTarget()
        let message = try await TrainingStore.shared.performWorkoutAction("nextMove", token: state.token)
        return .result(dialog: "\(message)")
    }
}

struct LockInShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: LogLiftIntent(), phrases: ["Log a set in \(.applicationName)", "Record a set in \(.applicationName)"],
                    shortTitle: "Log a set", systemImageName: "dumbbell")
        AppShortcut(intent: PreviousSetIntent(), phrases: ["What did I lift last time in \(.applicationName)", "Previous sets in \(.applicationName)"],
                    shortTitle: "Last time", systemImageName: "clock.arrow.circlepath")
        AppShortcut(intent: MoreRestIntent(), phrases: ["Extend my rest in \(.applicationName)", "Give me thirty more seconds in \(.applicationName)"],
                    shortTitle: "Extend rest", systemImageName: "timer")
        AppShortcut(intent: SkipRestIntent(), phrases: ["Skip rest in \(.applicationName)"],
                    shortTitle: "Skip rest", systemImageName: "forward.end")
        AppShortcut(intent: NextMoveIntent(), phrases: ["Next exercise in \(.applicationName)"],
                    shortTitle: "Next exercise", systemImageName: "arrow.right.circle")
    }
}

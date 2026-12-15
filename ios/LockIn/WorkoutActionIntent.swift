import AppIntents

/// LiveActivityIntent runs in the app process, where the paired session lives.
/// WidgetKit needs the declaration and never receives a pairing key.
struct WorkoutActionIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Control workout"
    static var isDiscoverable: Bool { false }
    @Parameter(title: "Action") var action: String
    @Parameter(title: "Current set") var token: String

    init() {}
    init(action: String, token: String) {
        self.action = action
        self.token = token
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        #if !LOCKIN_WIDGET
        try await TrainingStore.shared.performWorkoutAction(action, token: token)
        #endif
        return .result()
    }
}

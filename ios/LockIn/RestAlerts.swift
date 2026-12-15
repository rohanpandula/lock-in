import AlarmKit
import SwiftUI
import UserNotifications

@available(iOS 26, *)
private struct RestMetadata: AlarmMetadata {}

@MainActor final class RestAlerts: ObservableObject {
    static let shared = RestAlerts()
    @Published private(set) var enabled = UserDefaults.standard.bool(forKey: "restAlerts")
    @Published private(set) var message: String?
    @Published private(set) var requesting = false
    // One slot per device. Rescheduling a rest must also retire its old alert.
    private let id = UUID(uuidString: "AA1F1EB3-778E-4870-88F2-DE8068F3C189")!
    private var target: Date?
    private var initialized = false
    private var queue: Task<Void, Never>?

    @available(iOS 26, *)
    func configure(_ wantsAlerts: Bool, store: TrainingStore) async {
        guard !requesting else { return }
        requesting = true
        defer { requesting = false }
        message = nil
        if wantsAlerts {
            do {
                guard try await AlarmManager.shared.requestAuthorization() == .authorized else {
                    message = "Allow alarms for Lock In in Settings to use audible rest alerts."
                    return
                }
            } catch { message = "Couldn’t request alarm access."; return }
        }
        enabled = wantsAlerts
        UserDefaults.standard.set(enabled, forKey: "restAlerts")
        await setDeadline(store.timing.restEnd)
    }

    func setDeadline(_ deadline: Date?) async {
        guard #available(iOS 26, *) else { return }
        let desired = enabled ? deadline : nil
        if initialized && target == desired {
            await queue?.value
            return
        }
        let prior = queue
        initialized = true
        target = desired
        let task = Task { @MainActor in
            await prior?.value
            guard self.target == desired else { return }
            let service = AlarmManager.shared
            guard service.authorizationState == .authorized else {
                if self.enabled {
                    self.message = "Rest alarms need permission in Settings."
                    self.initialized = false
                }
                return
            }
            do {
                if try service.alarms.contains(where: { $0.id == self.id }) {
                    try service.cancel(id: self.id)
                }
                guard let end = desired, end.timeIntervalSinceNow > 1, self.enabled else { return }
                let alert: AlarmPresentation.Alert
                if #available(iOS 26.1, *) {
                    alert = .init(title: "Rest complete")
                } else {
                    alert = .init(title: "Rest complete", stopButton: .init(text: "Done", textColor: .white, systemImageName: "checkmark"))
                }
                let attributes = AlarmAttributes(presentation: .init(alert: alert), metadata: RestMetadata(), tintColor: .lime)
                _ = try await service.schedule(id: self.id, configuration: .alarm(schedule: .fixed(end), attributes: attributes))
                self.message = nil
            } catch {
                self.initialized = false
                self.message = "Couldn’t update the rest alarm. Check the timer in Lock In."
            }
        }
        queue = task
        await task.value
    }
}

@MainActor enum WeeklyReminder {
    static let key = "sundayRecap"
    static func clear() {
        ReminderDelegate.shared.showReview = false
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [key])
        center.removeDeliveredNotifications(withIdentifiers: [key])
        UserDefaults.standard.set(false, forKey: key)
    }

    static func schedule() async throws {
        let center = UNUserNotificationCenter.current()
        guard try await center.requestAuthorization(options: [.alert, .sound]) else {
            throw TrainingIssue("Allow notifications in Settings to get Sunday reminders.")
        }
        let content = UNMutableNotificationContent()
        content.title = "Your week in Lock In"
        content.body = "Open Today to review your training and plan next week."
        content.sound = .default
        var components = DateComponents()
        components.weekday = 1
        components.hour = 18
        components.minute = 0
        let trigger = UNCalendarNotificationTrigger(dateMatching: components, repeats: true)
        try await center.add(UNNotificationRequest(identifier: key, content: content, trigger: trigger))
        UserDefaults.standard.set(true, forKey: key)
    }
}

@MainActor final class ReminderDelegate: NSObject, ObservableObject, UNUserNotificationCenterDelegate {
    static let shared = ReminderDelegate()
    @Published var showReview = false

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                             didReceive response: UNNotificationResponse) async {
        let notification = response.notification.request.identifier
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
        await MainActor.run {
            if notification == WeeklyReminder.key { self.showReview = true }
        }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                             willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }
}

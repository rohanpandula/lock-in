import SwiftUI
import UserNotifications

extension Color {
    static let lime = Color(red: 0.799, green: 0.927, blue: 0.315)
    static let ink = Color(red: 0.059, green: 0.059, blue: 0.069)
    static let panel = Color(red: 0.103, green: 0.103, blue: 0.116)
    static let muted = Color(red: 0.672, green: 0.676, blue: 0.71)
    static let rule = Color.white.opacity(0.105)
}

extension View {
    func trainingCard() -> some View {
        padding(16).frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.panel, in: RoundedRectangle(cornerRadius: 19, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 19, style: .continuous).strokeBorder(Color.rule))
    }
    func kicker() -> some View {
        font(.system(.caption, design: .monospaced, weight: .semibold))
            .tracking(1.15).textCase(.uppercase).foregroundStyle(Color.muted)
    }
}

struct LimeButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.headline.bold()).frame(maxWidth: .infinity, minHeight: 52)
            .foregroundStyle(Color.ink)
            .background(Color.lime, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
            .opacity(enabled ? (configuration.isPressed ? 0.72 : 1) : 0.43)
    }
}

struct Wordmark: View {
    var body: some View {
        HStack(spacing: 9) {
            Image(systemName: "dumbbell.fill").foregroundStyle(Color.lime)
            Text("Lock In").fontWeight(.bold).tracking(-0.7)
        }.font(.title3).accessibilityElement(children: .combine)
    }
}

private struct Root: View {
    @Environment(\.scenePhase) private var phase
    @StateObject private var store = TrainingStore.shared
    @State private var tab = 0
    @ObservedObject private var reminders = ReminderDelegate.shared
    @State private var discard = false

    var body: some View {
        Group {
            if store.paired {
                TabView(selection: $tab) {
                    NavigationStack { TodayScreen() }
                        .tabItem { Label("Today", systemImage: "calendar") }.tag(0)
                    NavigationStack { HistoryScreen() }
                        .tabItem { Label("History", systemImage: "clock.arrow.circlepath") }.tag(1)
                    NavigationStack { BodyScreen() }
                        .tabItem { Label("Body", systemImage: "figure.arms.open") }.tag(2)
                    NavigationStack { SetupScreen() }
                        .tabItem { Label("Setup", systemImage: "slider.horizontal.3") }.tag(3)
                }
                .safeAreaInset(edge: .top, spacing: 0) { syncBanner }
            } else {
                LocalLogScreen().onAppear { tab = 0 }
            }
        }
        .onChange(of: phase, initial: true) { _, next in store.setActive(next == .active) }
        .onChange(of: store.paired) { _, paired in store.setActive(paired && phase == .active) }
        .onChange(of: reminders.showReview, initial: true) { _, requested in
            if requested { tab = 0 }
        }
        .sheet(isPresented: Binding(get: { reminders.showReview && store.paired && store.dashboard?.coach != nil && !store.tracking },
                                    set: { reminders.showReview = $0 })) {
            if let week = store.dashboard?.coach {
                ScrollView { WeeklyCoach(week: week, expand: true).padding() }
                    .background(Color.ink).presentationDragIndicator(.visible)
            }
        }
        .onOpenURL { url in
            guard store.paired, url.scheme == "lockin" else { return }
            if url.host == "today" { tab = 0; return }
            guard url.host == "workout" else { return }
            tab = 0
            if let active = store.activitySnapshot { store.focusBlock(active.block) }
            store.resumeWorkout = true
        }
        .environmentObject(store)
        .tint(Color.lime)
        .preferredColorScheme(.dark)
        .alert("Lock In", isPresented: Binding(get: { store.warning != nil }, set: { if !$0 { store.warning = nil } })) {
            Button("OK") { store.warning = nil }
        } message: { Text(store.warning ?? "") }
        .alert("Load the server workout?", isPresented: $discard) {
            Button("Keep this draft", role: .cancel) {}
            Button("Discard local edits", role: .destructive) { Task { await store.discardDraft() } }
        } message: { Text("This replaces unsynced changes on this device with the latest saved version.") }
    }

    @ViewBuilder private var syncBanner: some View {
        if store.conflict || store.offline {
            HStack(spacing: 10) {
                Image(systemName: store.conflict ? "exclamationmark.triangle" : "wifi.slash")
                Text(store.conflict ? "The workout changed on another device. Your draft is still here." :
                        store.dirty ? "Offline. Your sets are saved on this device." : "Trying to reconnect…")
                    .frame(maxWidth: .infinity, alignment: .leading)
                if store.conflict {
                    Button("Reload") { discard = true }
                } else {
                    Button("Retry") { Task { await store.activate() } }
                }
            }.font(.footnote.weight(.medium)).padding(.horizontal, 16).padding(.vertical, 10)
                .background(Color.panel)
        }
    }
}

@main struct LockInApp: App {
    init() {
        WatchBridge.shared.start()
        UNUserNotificationCenter.current().delegate = ReminderDelegate.shared
    }
    var body: some Scene {
        WindowGroup { Root() }
            .backgroundTask(.appRefresh(TrainingStore.refreshID)) {
                await TrainingStore.shared.refreshWidgetInBackground()
            }
    }
}

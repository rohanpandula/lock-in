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
    // Dismiss through one path, after SwiftUI finishes updating the alert.
    // A newer error must survive the previous alert closing.
    func warningAlert(_ title: LocalizedStringKey, message: Binding<String?>, visible: Bool = true) -> some View {
        let current = message.wrappedValue
        let shown = Binding(get: { visible && current != nil }, set: { showing in
            guard !showing, visible, let current else { return }
            Task { @MainActor in
                if message.wrappedValue == current { message.wrappedValue = nil }
            }
        })
        return alert(title, isPresented: shown) {
            Button("OK", role: .cancel) {}
        } message: { Text(current ?? "") }
    }

    // The floating iPad keypad intercepts the first tap on the checkmark or Log set.
    func setEntryKeyboard(weight: Bool) -> some View {
        let phone: UIKeyboardType = weight ? .decimalPad : .numberPad
        return keyboardType(UIDevice.current.userInterfaceIdiom == .pad ? .numbersAndPunctuation : phone)
    }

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
        }.font(.title3).fixedSize().accessibilityElement(children: .combine)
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
            if store.paired && store.draftUnavailable {
                ContentUnavailableView {
                    Label("Can’t open saved workout", systemImage: "lock.doc")
                } description: {
                    Text("Lock In couldn’t open your unsynced workout. Unlock this device and try again. Your saved log hasn’t changed.")
                } actions: {
                    Button("Try again") { Task { await store.activate() } }.buttonStyle(.borderedProminent)
                    Button("Discard local edits", role: .destructive) { discard = true }
                        .frame(minHeight: 44)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color.ink)
            } else if store.paired {
                TabView(selection: $tab) {
                    NavigationStack { TodayScreen(openHistory: { tab = 1 }) }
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
                NavigationStack {
                    ScrollView { WeeklyCoach(week: week, standalone: true).padding() }
                        .background(Color.ink)
                        .navigationTitle("Weekly review")
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button("Done") { reminders.showReview = false }
                            }
                        }
                }
                .presentationDetents(week.sessions == 0 ? [.medium, .large] : [.large])
                .presentationDragIndicator(.visible)
            }
        }
        .onOpenURL { url in
            guard store.paired, url.scheme == "lockin" else { return }
            if url.host == "today" {
                tab = 0
                // A restored widget can be behind even when the saved plan is unchanged.
                WidgetSnapshot.reload()
                return
            }
            guard url.host == "workout" else { return }
            tab = 0
            if let active = store.activitySnapshot { store.focusBlock(active.block) }
            store.resumeWorkout = true
        }
        .environmentObject(store)
        .tint(Color.lime)
        .preferredColorScheme(.dark)
        .warningAlert("Lock In", message: $store.warning, visible: !store.sessionPresented)
        .alert("Load the server workout?", isPresented: $discard) {
            Button("Keep this draft", role: .cancel) {}
            Button("Discard local edits", role: .destructive) {
                tab = 0
                Task { await store.discardDraft() }
            }
        } message: { Text("This replaces unsynced changes on this device with the latest saved version.") }
    }

    @ViewBuilder private var syncBanner: some View {
        if store.conflict || store.offline {
            HStack(spacing: 10) {
                Image(systemName: store.conflict ? "exclamationmark.triangle" : "wifi.slash")
                Text(store.conflict ? "The workout changed on another device. Your draft is still here." :
                        store.pendingSwap?.message ?? (store.dirty ? "Offline. Your sets are saved on this device." : "Trying to reconnect…"))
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

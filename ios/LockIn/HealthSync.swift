import SwiftUI
import HealthKit

@MainActor final class HealthSync: ObservableObject {
    static let shared = HealthSync()
    @Published private(set) var enabled = UserDefaults.standard.bool(forKey: "zoneSharing")
    @Published private(set) var busy = false
    @Published private(set) var message: String?
    private var generation = UUID()
    private var lastChecked = Date.distantPast

    func disconnect() {
        generation = UUID()
        enabled = false
        UserDefaults.standard.set(false, forKey: "zoneSharing")
        lastChecked = .distantPast
        message = nil
    }

    func automaticSync(store: TrainingStore) async {
        if #available(iOS 27, *), enabled, Date().timeIntervalSince(lastChecked) > 900,
           HKHealthStore.isHealthDataAvailable(), !store.tracking, !store.hasPendingEdits,
           !store.editing, !store.busy, !busy, store.dashboard != nil {
            await sync(store: store)
        }
    }

    func clear(store: TrainingStore) async {
        guard !busy, store.paired else { return }
        disconnect()
        busy = true
        defer { busy = false }
        do {
            let _: Ack = try await store.api.post("/api/health/clear", Ack())
            message = "Daily zone summaries removed from Lock In."
            await store.poll(force: true)
        } catch {
            message = "Sync is off. Couldn’t remove the shared summaries. Try again when connected."
        }
    }

    @available(iOS 27, *)
    func sync(store: TrainingStore, requesting: Bool = false) async {
        guard !busy, store.paired, let dashboard = store.dashboard, enabled || requesting,
              HKHealthStore.isHealthDataAvailable() else { return }
        busy = true
        let id = generation
        defer { busy = false }
        let health = HKHealthStore()
        let pulse = HKQuantityType(.heartRate)
        do {
            if requesting {
                try await health.requestAuthorization(toShare: [], read: [HKObjectType.workoutType(), pulse])
                guard id == generation, store.paired else { return }
                enabled = true
                UserDefaults.standard.set(true, forKey: "zoneSharing")
            }
            let period = HKQuery.predicateForSamples(withStart: Date().addingTimeInterval(-30 * 86400),
                                                     end: .now, options: .strictStartDate)
            let query = HKSampleQueryDescriptor(predicates: [.workout(period)], sortDescriptors: [])
            let workouts = try await query.result(for: health)
            let entries = workouts.compactMap { session -> ZoneRecord? in
                guard let group = session.zoneGroup(for: pulse), group.configuration.zones.count == 5 else { return nil }
                let zones = group.configuration.zones.sorted { $0.index < $1.index }
                var seconds = [Double](repeating: 0, count: 5)
                for value in group.zoneDurations {
                    guard let index = zones.firstIndex(where: { $0.index == value.zone.index }) else { return nil }
                    seconds[index] += value.duration
                }
                return ZoneRecord(start: session.startDate, end: session.endDate, seconds: seconds)
            }
            let timeZone = dashboard.timeZone.flatMap(TimeZone.init(identifier:)) ?? .current
            let days = ZoneRecord.summarize(entries, serverDay: dashboard.today, timeZone: timeZone)
            guard id == generation, enabled, store.paired, !Task.isCancelled else { return }
            lastChecked = Date()
            guard !days.isEmpty else {
                message = "No five-zone workouts visible in the last 28 days. Nothing was sent. Automatic checks are on. Check Workouts and Heart Rate access in Health."
                return
            }
            let _: Ack = try await store.api.post("/api/health/summary", ["days": days])
            guard id == generation else { return }
            message = "\(days.count) \(days.count == 1 ? "day" : "days") shared · \(Date.now.formatted(date: .omitted, time: .shortened))"
            if !store.tracking { await store.poll(force: true) }
        } catch {
            if id == generation {
                lastChecked = Date().addingTimeInterval(-12 * 60)
                message = "Zone sync failed. Check Health access and your connection, then try again."
            }
        }
    }
}

struct IntegrationSettings: View {
    @EnvironmentObject private var store: TrainingStore
    @ObservedObject private var health = HealthSync.shared
    @ObservedObject private var alarms = RestAlerts.shared
    @AppStorage("sundayRecap") private var reminder = false
    @State private var confirmClear = false
    @State private var scheduling = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if #available(iOS 27, *), HKHealthStore.isHealthDataAvailable() {
                VStack(alignment: .leading, spacing: 10) {
                    Label("Apple Health", systemImage: "heart.fill").font(.headline)
                    Text("Share daily minutes in five heart rate zones from the past 28 days with your paired server. Lock In checks on open and keeps individual readings on your device.")
                        .font(.subheadline).foregroundStyle(Color.muted)
                    if let status = health.message { Text(status).font(.footnote).foregroundStyle(.secondary) }
                    if health.busy { ProgressView().frame(maxWidth: .infinity) }
                    else {
                        Toggle("Share workout zones", isOn: Binding(get: { health.enabled }, set: { on in
                            if on { Task { await health.sync(store: store, requesting: true) } }
                            else { health.disconnect() }
                        })).disabled(store.dashboard == nil)
                        if health.enabled {
                            Button { Task { await health.sync(store: store) } } label: {
                                Text("Sync zones now").frame(minHeight: 44).contentShape(Rectangle())
                            }
                        }
                        Button(role: .destructive) { confirmClear = true } label: {
                            Text("Remove shared zone data").font(.footnote).frame(minHeight: 44).contentShape(Rectangle())
                        }
                    }
                }.trainingCard()
                .alert("Remove all Apple Health summaries from the server?", isPresented: $confirmClear) {
                    Button("Stop sync and remove", role: .destructive) { Task { await health.clear(store: store) } }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("This turns off sharing here. Other paired devices with sharing enabled can upload again. Apple Health won’t change.")
                }
            }
            VStack(alignment: .leading, spacing: 10) {
                Label("Training alerts", systemImage: "bell.badge").font(.headline)
                if #available(iOS 26, *) {
                    Toggle("Audible rest alarms", isOn: Binding(get: { alarms.enabled }, set: { value in
                        Task { await alarms.configure(value, store: store) }
                    })).disabled(alarms.requesting)
                    Text("Sound an alarm after each lift rest, including in Silent mode or Focus. Skip rest to cancel.")
                        .font(.footnote).foregroundStyle(Color.muted)
                    if let message = alarms.message { Text(message).font(.footnote).foregroundStyle(.orange) }
                    Divider()
                }
                Toggle("Sunday review at 6 PM", isOn: Binding(get: { reminder }, set: { requested in
                    if !requested { WeeklyReminder.clear(); return }
                    scheduling = true
                    Task {
                        defer { scheduling = false }
                        do { try await WeeklyReminder.schedule() } catch { store.report(error) }
                    }
                })).disabled(scheduling)
                Text("Get a weekly reminder on this device. Your recap is always available in Today.")
                    .font(.footnote).foregroundStyle(Color.muted)
            }.trainingCard()
            VStack(alignment: .leading, spacing: 10) {
                Label("Hands-free training", systemImage: "waveform").font(.headline)
                Text("Start a workout, then try Siri").kicker()
                ForEach(["Log a set in Lock In", "What did I lift last time in Lock In", "Extend my rest in Lock In",
                         "Skip rest in Lock In", "Next exercise in Lock In"], id: \.self) { phrase in
                    Text("“\(phrase)”").font(.subheadline)
                }
                Divider()
                Text("For bodyweight moves, Siri asks for reps. It asks for pounds only for weighted lifts. You confirm each set. Change the 30-second rest extension in Shortcuts. Open Lock In on Apple Watch for controls and live heart rate.")
                    .font(.footnote).foregroundStyle(Color.muted)
            }.trainingCard()
        }
    }
}

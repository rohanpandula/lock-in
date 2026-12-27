import Foundation
import Combine
import HealthKit

// Heart rate and saving are two separate choices. Recording permission alone
// never opts the user into a second workout when Tonal is writing to Health.
@MainActor final class HeartMonitor: NSObject, ObservableObject, HKWorkoutSessionDelegate, HKLiveWorkoutBuilderDelegate {
    @Published private var reading: PulseWindow.Reading?
    var bpm: Int? { reading?.visible() }
    @Published private(set) var active = false
    @Published private(set) var notice: String?
    @Published private(set) var collecting = false
    @Published private(set) var willSave = false
    @Published private(set) var saving = false
    private let health = HKHealthStore()
    private let heart = HKQuantityType(.heartRate)
    private var session: HKWorkoutSession?
    private var builder: HKLiveWorkoutBuilder?
    private var expiry: Task<Void, Never>?
    private var send: ((Int?, Date) -> Void)?
    private var attempt = UUID()
    private var lastSample = Date.distantPast

    func start(for cue: WatchCue, link: WatchLink) async {
        guard !active, !saving else { return }
        guard HKHealthStore.isHealthDataAvailable() else {
            notice = "Health is unavailable on this Watch."
            return
        }
        active = true
        notice = "Requesting access…"
        let id = UUID()
        attempt = id
        let workout = HKObjectType.workoutType()
        do {
            try await health.requestAuthorization(toShare: [workout], read: [heart])
            guard id == attempt else { return }
            guard link.cue?.session == cue.session else { stop(); return }
            guard health.authorizationStatus(for: workout) == .sharingAuthorized else {
                stop()
                notice = "Allow workouts and heart rate for Lock In in Health settings."
                return
            }

            let configuration = HKWorkoutConfiguration()
            configuration.activityType = cue.cardio ? .highIntensityIntervalTraining : .traditionalStrengthTraining
            configuration.locationType = .indoor
            let workoutSession = try HKWorkoutSession(healthStore: health, configuration: configuration)
            let collector = workoutSession.associatedWorkoutBuilder()
            let source = HKLiveWorkoutDataSource(healthStore: health, workoutConfiguration: configuration)
            for type in source.typesToCollect where type != heart { source.disableCollection(for: type) }
            source.enableCollection(for: heart, predicate: nil)
            collector.dataSource = source
            collector.delegate = self
            workoutSession.delegate = self
            session = workoutSession
            builder = collector
            send = { [weak link] bpm, at in link?.pulse(bpm, at: at, session: cue.session) }
            let now = Date()
            lastSample = now
            notice = "Waiting for heart rate…"
            workoutSession.startActivity(with: now)
            try await collector.beginCollection(at: now)
            guard id == attempt else { return }
            collecting = true
            if bpm == nil { waitForSample() }
        } catch {
            guard id == attempt else { return }
            stop()
            notice = "Heart rate unavailable. Check Health access and other active workouts."
        }
    }

    func optInToSaving() {
        guard collecting else { return }
        willSave = true
    }

    func stop(discard: Bool = false) {
        guard !saving else { return }
        let save = !discard && collecting && willSave && session?.state == .running
        willSave = false
        collecting = false
        attempt = UUID()
        expiry?.cancel()
        expiry = nil
        builder?.delegate = nil
        session?.delegate = nil
        if let session, session.state != .ended { session.end() }
        if save, let builder {
            saving = true
            let end = Date()
            Task {
                defer { saving = false }
                do {
                    try await builder.endCollection(at: end)
                    guard let result = try await builder.finishWorkout() else {
                        notice = "Health didn’t confirm the save. Check Health on iPhone."
                        return
                    }
                    if #available(watchOS 27, *), result.zoneGroup(for: heart)?.configuration.zones.count == 5 {
                        notice = "Saved to Health with heart rate zones."
                    } else {
                        notice = "Saved to Health. Five-zone data unavailable."
                    }
                } catch {
                    notice = "Couldn’t confirm the save. Check Health on iPhone."
                }
            }
        } else {
            builder?.discardWorkout()
        }
        session = nil
        builder = nil
        send?(nil, .now)
        send = nil
        reading = nil
        active = false
        notice = nil
    }

    private func waitForSample(until deadline: ContinuousClock.Instant = PulseWindow.deadline(for: .now)) {
        expiry?.cancel()
        expiry = Task { [weak self] in
            do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
            guard !Task.isCancelled else { return }
            self?.reading = nil
            self?.send?(nil, .now)
            self?.notice = "No reading. Check watch fit and heart rate access."
        }
    }

    nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didChangeTo toState: HKWorkoutSessionState,
                                    from fromState: HKWorkoutSessionState, date: Date) {
        guard toState == .ended || toState == .stopped else { return }
        Task { @MainActor in
            if self.session === workoutSession { self.stop(discard: true) }
        }
    }

    nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: Error) {
        Task { @MainActor in
            guard self.session === workoutSession else { return }
            self.stop(discard: true)
            self.notice = "Monitoring interrupted. Check for another workout."
        }
    }

    nonisolated func workoutBuilderDidCollectEvent(_ workoutBuilder: HKLiveWorkoutBuilder) {}

    nonisolated func workoutBuilder(_ workoutBuilder: HKLiveWorkoutBuilder, didCollectDataOf types: Set<HKSampleType>) {
        Task { @MainActor in
            guard self.builder === workoutBuilder, types.contains(self.heart),
                  let stats = workoutBuilder.statistics(for: self.heart),
                  let quantity = stats.mostRecentQuantity(),
                  let at = stats.mostRecentQuantityDateInterval()?.end,
                  at > self.lastSample, abs(at.timeIntervalSinceNow) < PulseWindow.lifetime else { return }
            let rate = quantity.doubleValue(for: HKUnit.count().unitDivided(by: .minute()))
            guard (1...300).contains(rate) else { return }
            self.lastSample = at
            let deadline = PulseWindow.deadline(for: at)
            self.reading = .init(bpm: Int(rate.rounded()), expires: deadline)
            self.send?(self.bpm, at)
            self.notice = nil
            self.waitForSample(until: deadline)
        }
    }
}

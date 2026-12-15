#if os(iOS) || os(watchOS)
import Foundation
import Combine
import WatchConnectivity

// The phone owns every edit. Only the current public exercise, timer and a
// single-use command token cross the bridge. No server credential, notes,
// personal exercise labels, or Health history enter the Watch app context.
struct WatchCue: Codable, Equatable {
    let session: UUID
    let token, exercise: String
    let completed, total: Int
    let canComplete, hasNext, isInterval, cardio: Bool
    let restEnd, intervalEnd: Date?
    let pausedSeconds: TimeInterval?
    let rounds, work, rest: Int
    let nextSet: Int?
    let sets: Int
    let repRange: String
}

private struct WatchFrame: Codable {
    let issued: Date
    let cue: WatchCue?
}

enum WatchAction: String, Codable {
    case refresh, completeSet, skipRest, extendRest, toggleInterval, nextMove
}

private struct WatchRequest: Codable {
    let action: WatchAction
    let token: String?
    let session: UUID?
}

private struct WatchReply: Codable {
    let frame: WatchFrame
    let message: String?
    let accepted: Bool
}

// Sent only by interactive WC messages. Never queued or stored in application context.
private struct Pulse: Codable {
    let session: UUID
    let at: Date
    let bpm: Int?
}

#if os(iOS)
@MainActor final class WatchBridge: NSObject, ObservableObject, WCSessionDelegate {
    static let shared = WatchBridge()
    @Published private(set) var heartRate: Int?
    private var heartExpiry: Task<Void, Never>?
    private var lastPulse = Date.distantPast
    private var sessionKey: String?
    private var sessionID = UUID()
    private var frame = WatchFrame(issued: .distantPast, cue: nil)
    private var commandRunning = false
    private var started = false

    func start() {
        guard !started, WCSession.isSupported() else { return }
        started = true
        let wc = WCSession.default
        wc.delegate = self
        wc.activate()
    }

    func update(_ store: TrainingStore) {
        guard WCSession.isSupported() else { return }
        let cue = cue(for: store)
        guard cue != frame.cue || frame.issued == .distantPast else { return }
        frame = WatchFrame(issued: .now, cue: cue)
        publish()
    }

    private func cue(for store: TrainingStore) -> WatchCue? {
        guard store.paired, let snapshot = store.activitySnapshot, let key = store.sessionKey,
              let workout = store.workout, let live = store.live,
              workout.blocks.indices.contains(snapshot.block),
              workout.blocks[snapshot.block].items.indices.contains(snapshot.movement) else {
            sessionKey = nil
            resetPulse()
            return nil
        }
        if key != sessionKey {
            sessionKey = key
            sessionID = UUID()
            resetPulse()
        }
        let item = workout.blocks[snapshot.block].items[snapshot.movement]
        return WatchCue(session: sessionID, token: snapshot.token, exercise: item.name,
                        completed: snapshot.completed, total: snapshot.total,
                        canComplete: snapshot.canComplete, hasNext: snapshot.hasNext,
                        isInterval: snapshot.isInterval, cardio: workout.kind == "AERO",
                        restEnd: snapshot.restEnd, intervalEnd: snapshot.intervalEnd,
                        pausedSeconds: snapshot.pausedSeconds, rounds: item.rounds ?? 0,
                        work: item.work ?? 0, rest: item.rest,
                        nextSet: live.rows(for: item).firstIndex { !$0.done }.map { $0 + 1 },
                        sets: item.rowCount, repRange: item.repRange)
    }

    private func publish() {
        let wc = WCSession.default
        guard wc.activationState == .activated, wc.isPaired, wc.isWatchAppInstalled,
              frame.issued != .distantPast, let data = try? JSONEncoder().encode(frame) else { return }
        // Application context coalesces while offline. Interactive delivery makes
        // a newly started rest timer visible immediately when the Watch is awake.
        if wc.applicationContext["workout"] as? Data != data {
            try? wc.updateApplicationContext(["workout": data])
        }
        if wc.isReachable { wc.sendMessageData(data, replyHandler: nil, errorHandler: nil) }
    }

    private func resetPulse() {
        heartExpiry?.cancel()
        heartExpiry = nil
        if heartRate != nil { heartRate = nil }
    }

    private func receive(_ pulse: Pulse) {
        guard pulse.session == frame.cue?.session, pulse.at > lastPulse,
              abs(pulse.at.timeIntervalSinceNow) < 20 else { return }
        lastPulse = pulse.at
        guard let bpm = pulse.bpm, (1...300).contains(bpm) else { resetPulse(); return }
        heartRate = bpm
        heartExpiry?.cancel()
        heartExpiry = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(20)) } catch { return }
            self?.heartRate = nil
        }
    }

    private func reply(_ request: WatchRequest) async -> WatchReply {
        let store = TrainingStore.shared
        // WatchConnectivity may cold-launch the phone without presenting a
        // scene. Restore the workout before answering, never replay a tap from
        // the previous process against the new in-memory session.
        if store.paired && store.workout == nil && !store.busy { await store.activate() }
        update(store)
        guard request.action != .refresh else {
            return WatchReply(frame: frame, message: nil, accepted: true)
        }
        guard !commandRunning, let cue = frame.cue, cue.session == request.session, cue.token == request.token else {
            return WatchReply(frame: frame, message: "Workout changed. Check the current set.", accepted: false)
        }
        commandRunning = true
        defer { commandRunning = false }
        do {
            let status = try await store.performWorkoutAction(request.action.rawValue, token: cue.token)
            update(store)
            return WatchReply(frame: frame, message: status, accepted: true)
        } catch {
            update(store)
            return WatchReply(frame: frame, message: "Check the workout on iPhone before continuing.", accepted: false)
        }
    }

    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState,
                             error: Error?) {
        Task { @MainActor in self.publish() }
    }
    nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
        Task { @MainActor in self.resetPulse(); self.publish() }
    }
    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        Task { @MainActor in self.publish() }
    }
    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {
        Task { @MainActor in self.resetPulse() }
    }
    nonisolated func sessionDidDeactivate(_ session: WCSession) { session.activate() }
    nonisolated func session(_ session: WCSession, didReceiveMessageData messageData: Data) {
        guard let pulse = try? JSONDecoder().decode(Pulse.self, from: messageData) else { return }
        Task { @MainActor in self.receive(pulse) }
    }
    nonisolated func session(_ session: WCSession, didReceiveMessageData messageData: Data,
                             replyHandler: @escaping (Data) -> Void) {
        guard let request = try? JSONDecoder().decode(WatchRequest.self, from: messageData) else {
            replyHandler(Data())
            return
        }
        Task { @MainActor in
            let response = await self.reply(request)
            replyHandler((try? JSONEncoder().encode(response)) ?? Data())
        }
    }
}
#elseif os(watchOS)
import WatchKit

@MainActor final class WatchLink: NSObject, ObservableObject, WCSessionDelegate {
    @Published private(set) var cue: WatchCue?
    @Published private(set) var connected = false
    @Published private(set) var busy = false
    @Published private(set) var message: String?
    private var latest = Date.distantPast
    private var timeout: Task<Void, Never>?
    private var expiry: Task<Void, Never>?
    private var pending: UUID?
    private var needsRefresh = true

    var canAct: Bool { connected && !busy && !needsRefresh }

    func start() {
        guard WCSession.isSupported() else { return }
        let wc = WCSession.default
        wc.delegate = self
        if wc.activationState == .activated { reconnect() }
        else { wc.activate() }
    }

    private func reconnect() {
        let wc = WCSession.default
        guard wc.activationState == .activated else {
            connected = false
            needsRefresh = true
            return
        }
        connected = wc.isReachable
        if let data = wc.receivedApplicationContext["workout"] as? Data { receive(data) }
        if connected && !busy { send(.refresh) }
        if !connected { needsRefresh = true }
    }

    private func receive(_ data: Data) {
        if let next = try? JSONDecoder().decode(WatchFrame.self, from: data) { apply(next) }
    }

    private func apply(_ frame: WatchFrame) {
        guard frame.issued > latest else { return }
        latest = frame.issued
        expiry?.cancel()
        let lifetime = frame.issued.addingTimeInterval(3 * 3600).timeIntervalSinceNow
        guard let next = frame.cue, lifetime > 0 else { cue = nil; message = nil; return }
        cue = next
        expiry = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(lifetime)) } catch { return }
            self?.cue = nil
        }
    }

    func pulse(_ bpm: Int?, session: UUID) {
        let wc = WCSession.default
        guard wc.activationState == .activated, wc.isReachable,
              let data = try? JSONEncoder().encode(Pulse(session: session, at: .now, bpm: bpm)) else { return }
        wc.sendMessageData(data, replyHandler: nil, errorHandler: nil)
    }

    func send(_ action: WatchAction) {
        let wc = WCSession.default
        guard !busy, action == .refresh || canAct else { return }
        guard wc.activationState == .activated && wc.isReachable else {
            connected = false
            needsRefresh = true
            return
        }
        let request = WatchRequest(action: action, token: cue?.token, session: cue?.session)
        guard let data = try? JSONEncoder().encode(request) else { return }
        busy = true
        message = nil
        let id = UUID()
        pending = id
        timeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(12)) } catch { return }
            self?.resolve(id, action, nil)
        }
        wc.sendMessageData(data, replyHandler: { data in
            let reply = try? JSONDecoder().decode(WatchReply.self, from: data)
            Task { @MainActor in self.resolve(id, action, reply) }
        }, errorHandler: { _ in
            Task { @MainActor in self.resolve(id, action, nil) }
        })
    }

    private func resolve(_ id: UUID, _ action: WatchAction, _ reply: WatchReply?) {
        guard id == pending else { return }
        pending = nil
        busy = false
        timeout?.cancel()
        connected = WCSession.default.isReachable
        // Never enqueue or repeat a mutation after a missing acknowledgement.
        guard let reply else {
            needsRefresh = true
            message = action == .refresh ? "Open Lock In on iPhone." : "No reply. Refresh to check your set."
            return
        }
        needsRefresh = false
        apply(reply.frame)
        message = reply.message
        if action != .refresh { WKInterfaceDevice.current().play(reply.accepted ? .click : .failure) }
    }

    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState,
                             error: Error?) {
        Task { @MainActor in self.reconnect() }
    }
    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        Task { @MainActor in self.reconnect() }
    }
    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        guard let data = applicationContext["workout"] as? Data else { return }
        Task { @MainActor in self.receive(data) }
    }
    nonisolated func session(_ session: WCSession, didReceiveMessageData messageData: Data) {
        Task { @MainActor in self.receive(messageData) }
    }
}
#endif
#endif

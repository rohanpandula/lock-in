import Foundation
import Combine
#if os(iOS)
import UIKit
import BackgroundTasks
#endif

private struct SaveConfirmation<Result: Decodable>: Decodable {
    let saved: Bool
    let result: Result?
}

extension LockAPI {
    // After a connection change the write can be on the server even if its
    // response never arrived. Check that specific save without replaying it.
    func confirmedSave<Body: Encodable, Result: Decodable>(_ path: String, _ body: Body,
                                                           kind: String, id: UUID) async throws -> Result {
        do { return try await post(path, body) }
        catch {
            if let status = (error as? LockAPIError)?.status, (1..<500).contains(status) { throw error }
            try Task.checkCancellation()
            let confirmation: SaveConfirmation<Result>? = try? await get("/api/receipt?kind=\(kind)&requestId=\(id.uuidString)")
            if let confirmation, confirmation.saved, let result = confirmation.result { return result }
            throw error
        }
    }
}

// Only an unsent draft and its plan need a local copy. The server owns history.
struct DraftBackup: Codable {
    var live: LiveWorkout
    var workout: Workout

    // Legacy pairings always belong to the original log. Additional logs have
    // a stable UUID in the Keychain, so a revoked device can safely re-pair.
    static func location(_ scope: UUID?) -> URL {
        let file = scope.map { "ActiveWorkout-" + $0.uuidString + ".json" } ?? "ActiveWorkout.json"
        #if LOCKIN_SYNC_TESTS
        return URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent().appending(path: file)
        #else
        return URL.applicationSupportDirectory.appending(path: file)
        #endif
    }

    func save(_ scope: UUID? = nil) throws {
        let file = Self.location(scope)
        let directory = file.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try JSONEncoder().encode(self).write(to: file, options: [.atomic, .completeFileProtection])
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        var url = file
        try url.setResourceValues(flags)
    }
    static func remove(_ scope: UUID?) throws {
        do { try FileManager.default.removeItem(at: location(scope)) }
        catch CocoaError.fileNoSuchFile { return }
    }
    static func clear(_ scope: UUID? = nil) { try? remove(scope) }
    static func load(_ scope: UUID? = nil) throws -> Self? {
        // A protected file can be present even when a metadata check fails.
        do { return try JSONDecoder().decode(Self.self, from: Data(contentsOf: location(scope))) }
        catch CocoaError.fileReadNoSuchFile { return nil }
    }
}

@MainActor final class TrainingStore: ObservableObject {
    static let shared = TrainingStore()
    let api: LockAPI
    let activity = WorkoutActivity()
    @Published var resumeWorkout = false
    @Published var activeBlock = 0
    @Published var activeMovement = 0
    @Published var workoutStartedAt: Date?
    var tracking: Bool { workoutStartedAt != nil }
    @Published var displayingActivity = false
    // A second tap may arrive from the countdown that preceded a rest extension.
    var extendedRest: (before: String, after: String)?
    @Published var timing = WorkoutTiming() {
        didSet {
            if oldValue.restEnd != timing.restEnd {
                extendedRest = nil
                #if os(iOS)
                Task { await RestAlerts.shared.setDeadline(timing.restEnd) }
                #endif
            }
        }
    }
    @Published var activityMessage: String?
    @Published var allowActivity = UserDefaults.standard.object(forKey: "workoutLiveActivity") as? Bool ?? true
    @Published var paired: Bool
    @Published var dashboard: Dashboard?
    @Published var workout: Workout?
    @Published var live: LiveWorkout?
    @Published var changeID = 0
    @Published private var writing = false
    // A swap may already have changed the plan. Never edit its old rows or
    // repeat the POST while waiting to read the replacement.
    struct PendingSwap {
        let from, to, reason: String
        let revision: Int
        let confirmed: Bool
        var message: String {
            confirmed ? "Replacement saved. Reconnecting to load your workout." :
                "Checking whether your replacement was saved. Reconnecting…"
        }
    }
    @Published private(set) var pendingSwap: PendingSwap?
    var busy: Bool { writing || pendingSwap != nil }
    @Published var offline = false
    @Published var loadFailed = false
    @Published private(set) var draftUnavailable = false
    private var checkedDraft = false
    @Published var conflict = false
    @Published var dirty = false
    @Published var saving = false
    @Published var warning: String?
    @Published var result: WorkoutResult?
    @Published var editing = false
    @Published var sessionPresented = false
    private var unconfirmedLog: (entry: LogEntry, id: UUID)?
    private var editID = 0
    private var reading = false
    private var heartbeat: Task<Void, Never>?
    private var delayedSave: Task<Void, Never>?
    private var sessionID = UUID()
    private var lastUpdate: String?
    private var activityUpdates: AnyCancellable?

    init() {
        let api = LockAPI()
        self.api = api
        paired = api.isPaired
        #if os(iOS)
        if (!paired && UIApplication.shared.isProtectedDataAvailable) || !allowActivity { activity.endAll() }
        #endif
        // Observe the model even while a sheet covers the tab hierarchy. Coalesce
        // related edits and never send typing or health updates to ActivityKit.
        activityUpdates = objectWillChange
            .receive(on: RunLoop.main)
            .map { [weak self] _ in self?.activitySnapshot }
            .removeDuplicates()
            .sink { [weak self] state in
                guard let self else { return }
                #if os(iOS)
                WatchBridge.shared.update(self)
                #endif
                guard let state, self.allowActivity else { return }
                self.activity.update(state)
            }
    }
    var tonalConfigured: Bool { dashboard?.tonal.configured ?? false }
    var hasPhoneWorkout: Bool { tracking || live?.started == true }
    var idleHandoff: TonalHandoff? { hasPhoneWorkout ? nil : dashboard?.tonal.handoff }
    var canReviewTonal: Bool {
        tonalConfigured && workout?.isBodyweight == false && !hasPhoneWorkout && idleHandoff == nil
    }
    var hasPendingEdits: Bool { dirty || saving || conflict || draftUnavailable }
    var syncText: String {
        if pendingSwap != nil { return offline ? "Retry" : "Refreshing…" }
        if draftUnavailable { return "Draft unavailable" }
        if conflict { return "Review edits" }
        if offline { return dirty ? "Unsynced" : "Offline" }
        if saving || dirty { return "Saving…" }
        return "Synced"
    }

    func pair(code: String, name: String) async {
        guard !busy else { return }
        writing = true
        defer { writing = false }
        do {
            try await api.pair(code: code, name: name)
            paired = true
            warning = nil
        } catch { report(error) }
    }
    func signOut() {
        guard !hasPendingEdits else {
            warning = "Sync your workout before disconnecting this device."
            return
        }
        clear()
    }
    private func clear() {
        finishTracking()
        heartbeat?.cancel()
        delayedSave?.cancel()
        #if os(iOS)
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.refreshID)
        WidgetSnapshot.clear()
        HealthSync.shared.disconnect()
        WeeklyReminder.clear()
        Task { await RestAlerts.shared.setDeadline(nil) }
        #endif
        api.clearSession()
        sessionID = UUID()
        unconfirmedLog = nil
        sessionPresented = false
        paired = false
        pendingSwap = nil
        checkedDraft = false
        draftUnavailable = false
        loadFailed = false
        offline = false
        workout = nil
        dashboard = nil
        live = nil
        result = nil
        lastUpdate = nil
        dirty = false
        conflict = false
        editing = false
        changeID += 1
    }
    func report(_ error: Error) {
        if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
        if let issue = error as? LockAPIError {
            if issue.status == 401 && paired {
                clear()
                warning = "Your device pairing ended. Enter a new code to reconnect."
                return
            }
            if issue.status == 409 { conflict = true; return }
            if issue.status == 0 { offline = true }
        }
        warning = error.localizedDescription
    }
    // A full-screen training view can remove the tab view from the hierarchy.
    // Keep the update loop tied to the scene so it runs while training, too.
    func setActive(_ active: Bool) {
        heartbeat?.cancel()
        heartbeat = nil
        #if os(iOS)
        if active { WatchBridge.shared.start() }
        // An intent can start the process while Keychain is locked. Retry on
        // unlock before presenting a new pairing flow or ending an activity.
        if active && !paired && UIApplication.shared.isProtectedDataAvailable {
            if api.retryKeychain() { paired = true }
            else { activity.endAll(); WidgetSnapshot.clear() }
        }
        if !active && paired { Self.scheduleWidgetRefresh() }
        #endif
        guard active, paired else {
            if paired { Task { await save() } }
            return
        }
        heartbeat = Task { [weak self] in
            await self?.activate()
            #if os(iOS)
            if let self, self.paired {
                await HealthSync.shared.automaticSync(store: self)
                await RestAlerts.shared.setDeadline(self.timing.restEnd)
            }
            #endif
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(4)) } catch { return }
                await self?.poll()
                #if os(iOS)
                if let self, self.paired, !self.offline {
                    await HealthSync.shared.automaticSync(store: self)
                }
                #endif
            }
        }
    }

    // Every entry point must account for unsynced work before loading a
    // clean plan. A failed read never gives a subsequent poll permission
    // to replace the file. Foreground activation and Try again retry it.
    private func checkDraft(retry: Bool = false) -> Bool {
        if checkedDraft { return true }
        guard !draftUnavailable || retry else { return false }
        do {
            if let pending = try DraftBackup.load(api.draftScope) {
                live = pending.live
                workout = pending.workout
                restoreTracking()
                dirty = true
            } else if draftUnavailable {
                return false
            }
            checkedDraft = true
            draftUnavailable = false
            return true
        } catch {
            draftUnavailable = true
            return false
        }
    }

    func activate() async {
        guard paired, checkDraft(retry: true) else { return }
        api.preferLAN()
        await poll(force: true)
    }

    func poll(force: Bool = false) async {
        guard paired, !writing, !reading, !saving, !conflict, checkDraft() else { return }
        if pendingSwap != nil {
            reading = true
            defer { reading = false }
            await refresh()
            return
        }
        // A field may need correction after the keyboard closes. Its rejected
        // text stays in the editor. Retry the valid draft without reloading it.
        if dirty && (offline || !editing || force) { await save() }
        guard paired, !hasPendingEdits, !editing || force else { return }
        if force || dashboard == nil || workout == nil { await refresh(); return }
        let version = editID, id = sessionID
        reading = true
        defer { reading = false }
        do {
            let next: LiveWorkout = try await api.get("/api/live")
            guard id == sessionID, version == editID, !busy, !editing, !hasPendingEdits else { return }
            offline = false
            if next.revision != live?.revision || next.day != live?.day || next.update != lastUpdate {
                await refresh()
            }
        } catch {
            if (error as? LockAPIError)?.status == 401 { report(error) }
            else if !Task.isCancelled { offline = true }
        }
    }

    func refresh() async {
        guard paired, checkDraft(), !hasPendingEdits else { return }
        let version = editID, id = sessionID
        do {
            let state: Dashboard = try await api.get("/api/state")
            let query = state.live.plan?.query ?? "minutes=\(state.next.minutes)"
            let next: Workout = try await api.get("/api/session?\(query)")
            guard id == sessionID, version == editID, !hasPendingEdits,
                  state.live.revision >= (live?.revision ?? 0) else { return }
            // A normal refresh must never take over an active editor. During an
            // explicit swap the form is disabled and only the chosen lift changes.
            guard !editing || live == nil || pendingSwap != nil else { return }
            if let swap = pendingSwap {
                // An accepted swap advances the draft by one. A read from before
                // that write must never unlock the exercise it just replaced.
                if swap.confirmed && state.live.revision <= swap.revision {
                    offline = true
                    return
                }
                // A new exercise alone cannot confirm why it was chosen. Report a
                // lost reply even when a separate draft conflict needs attention.
                pendingSwap = nil
                if !swap.confirmed {
                    if swap.reason == "pain" {
                        warning = "Couldn’t confirm the two-week rest. Check Resting in Setup → Exercise preferences before relying on it."
                    } else if swap.reason == "dislike" {
                        warning = "This dislike may not have been counted. Check the current workout before choosing another replacement."
                    } else if next.exercises.contains(where: { $0.key == swap.from }) ||
                                !next.exercises.contains(where: { $0.key == swap.to }) {
                        warning = "Couldn’t confirm the replacement. Check the latest workout before trying again."
                    }
                }
                // The editor still owns a local correction. If its lift changed
                // elsewhere, preserve the old form until the user chooses Reload.
                if editing, let workout, let live,
                   state.live.revision > swap.revision + 1 || state.live.day != live.day ||
                   state.live.plan != live.plan || workout.exercises.contains(where: { item in
                       item.key != swap.from && !next.exercises.contains { $0.id == item.id }
                   }) {
                    offline = false
                    conflict = true
                    return
                }
            }
            let oldKey = sessionKey
            let previous = live
            let reset = live?.plan != nil && state.live.plan == nil
            let loggedElsewhere = state.live.plan == nil && state.week.done > (dashboard?.week.done ?? state.week.done)
            loadFailed = false
            // A receipt may outlive a dropped next-plan read. Retire it only
            // when this week's identified sessions prove it is no longer there.
            if let result, let id = result.id,
               result.day >= state.week.start, result.day <= state.today,
               state.week.sessions.allSatisfy({ $0.id != nil && $0.id != id }) {
                self.result = nil
            }
            dashboard = state
            live = state.live
            lastUpdate = state.live.update
            workout = next
            #if os(iOS)
            updateWidget()
            #endif
            if tracking && (oldKey != sessionKey || reset || loggedElsewhere) {
                finishTracking()
            } else if oldKey == nil {
                restoreTracking()
            } else if !next.blocks.indices.contains(activeBlock) {
                activeBlock = 0
                activeMovement = 0
            } else if !next.blocks[activeBlock].items.indices.contains(activeMovement) {
                activeMovement = 0
            }
            if tracking, let previous, previous.revision < state.live.revision {
                followSharedProgress(from: previous, to: state.live, in: next)
            }
            offline = false
            changeID += 1
        } catch {
            guard !Task.isCancelled, id == sessionID, version == editID else { return }
            if (error as? LockAPIError)?.status == 401 { report(error); return }
            if dashboard == nil || workout == nil {
                // A receipt already confirms the save. Its next-plan section
                // handles a failed read without presenting a save error.
                if result == nil && !loadFailed && (error as? LockAPIError)?.status != 0 { report(error) }
                loadFailed = true
            }
            offline = true
        }
    }

    // A check on another screen can retire the current target. Use the same
    // sequence as a local tap. There is no remote start time for a new timer.
    private func followSharedProgress(from previous: LiveWorkout, to current: LiveWorkout, in plan: Workout) {
        if let suspended = timing.suspended {
            for id in suspended.keys where !plan.exercises.contains(where: {
                $0.id == id && current.rows(for: $0).contains { !$0.done }
            }) { timing.resetInterval(id) }
        }
        if let timed = timing.itemID,
           !plan.exercises.contains(where: { $0.id == timed && current.rows(for: $0).contains { !$0.done } }) {
            timing.stopClock()
        } else if timing.restEnd != nil && previous.checked != current.checked {
            timing.stopClock()
        }
        guard plan.blocks.indices.contains(activeBlock),
              plan.blocks[activeBlock].items.indices.contains(activeMovement) else { return }
        let item = plan.blocks[activeBlock].items[activeMovement]
        let rows = current.rows(for: item)
        guard let index = previous.rows(for: item).firstIndex(where: { !$0.done }),
              rows.indices.contains(index), rows[index].done else { return }
        if let next = plan.following(item, at: index, in: current).next {
            focusMovement(next)
        }
    }

    func edit(_ row: SetEntry, in item: Exercise, at index: Int) {
        guard !busy, !conflict, var next = live, let workout else { return }
        let entries = next.rows(for: item)
        guard entries.indices.contains(index), workout.exercises.contains(where: { $0.id == item.id }) else { return }
        var row = row
        if row.done && item.aero != true {
            let validReps = Int(row.r ?? "").map { (1...500).contains($0) } == true
            let validWeight = row.w?.isEmpty != false || Double(row.w ?? "").map { (0...1000).contains($0) } == true
            if !validReps || !validWeight { row.done = false }
        }
        guard row != entries[index] else { return }
        focusMovement(item)
        next.plan = workout.plan
        next.set(row, for: item, at: index)
        live = next
        if row.done != entries[index].done {
            timing.suspend()
            timing.resetInterval(item.id)
            if row.done {
                let step = workout.following(item, at: index, in: next)
                if let upcoming = step.next {
                    focusMovement(upcoming)
                    if step.rest > 0 { timing.rest(step.rest, for: upcoming) }
                }
            }
        }
        draftChanged()
    }

    func editNotes(_ value: String) {
        guard !busy, !conflict, var next = live, let workout else { return }
        let text = String(value.prefix(2000))
        guard (next.notes ?? "") != text else { return }
        next.plan = workout.plan
        next.notes = text
        live = next
        draftChanged()
    }

    private func draftChanged() {
        editID += 1
        dirty = true
        cacheDraft()
        delayedSave?.cancel()
        delayedSave = Task {
            do { try await Task.sleep(for: .milliseconds(320)) } catch { return }
            delayedSave = nil
            await save()
        }
    }
    private func cacheDraft() {
        guard let workout, let live else { return }
        do { try DraftBackup(live: live, workout: workout).save(api.draftScope) }
        catch { warning = "Couldn’t protect a local copy. Keep the app open until it syncs." }
    }

    func save() async {
        guard dirty, paired, !saving, !conflict, !Task.isCancelled else { return }
        saving = true
        defer { saving = false }
        while dirty, let outgoing = live, paired {
            let version = editID, id = sessionID
            do {
                let saved: LiveWorkout
                do {
                    saved = try await api.post("/api/live", outgoing)
                } catch let issue as LockAPIError where issue.status == 409 {
                    // An acknowledgement may have been lost on a network change.
                    let remote: LiveWorkout = try await api.get("/api/live")
                    guard remote.matches(outgoing) else { throw issue }
                    saved = remote
                }
                guard id == sessionID else { return }
                live?.revision = saved.revision
                offline = false
                if editID == version {
                    dirty = false
                    live = saved
                    DraftBackup.clear(api.draftScope)
                } else { cacheDraft() }
            } catch {
                if (error as? LockAPIError)?.status == 0 || error is URLError || Task.isCancelled { offline = true }
                else { report(error) }
                return
            }
        }
    }

    func discardDraft() async {
        guard paired, !saving, !busy, conflict || draftUnavailable || dirty else { return }
        do { try DraftBackup.remove(api.draftScope) }
        catch {
            warning = "Couldn’t remove the local draft. Unlock this device and try again."
            return
        }
        finishTracking()
        checkedDraft = true
        draftUnavailable = false
        dirty = false
        conflict = false
        workout = nil
        live = nil
        editID += 1
        await refresh()
    }

    private func begin(preserveEditing: Bool = false) async -> Bool {
        guard !busy, !conflict else { return false }
        writing = true
        if !preserveEditing { editing = false }
        delayedSave?.cancel()
        while saving { try? await Task.sleep(for: .milliseconds(30)); if Task.isCancelled { writing = false; return false } }
        await save()
        guard !hasPendingEdits, paired else { writing = false; return false }
        editID += 1
        return true
    }

    func change(to plan: Plan, reviewed: LiveWorkout? = nil) async {
        guard await begin() else { return }
        defer { writing = false }
        guard var next = live else { return }
        if let reviewed, !next.matches(reviewed) {
            warning = "This workout changed on another device. Review the newer entries before replacing it."
            return
        }
        do {
            // Keep an explicit easy-day override. Otherwise let the server choose
            // the effort for the new time budget from the same recovery inputs.
            let automatic = workout?.minutes != plan.minutes && workout?.autoEffort == workout?.effort
            let query = automatic ? "kind=\(plan.kind)&minutes=\(plan.minutes)" : plan.query
            let updated: Workout = try await api.get("/api/session?\(query)")
            next.plan = updated.plan
            next.draft = [:]
            next.notes = ""
            let saved: LiveWorkout = try await api.post("/api/live", next)
            finishTracking()
            workout = updated
            live = saved
            #if os(iOS)
            updateWidget()
            #endif
            offline = false
        } catch { report(error) }
    }
    func saveToTonal(plan: Plan, day: String, revision: Int, reviewed: [String:String]) async throws -> String {
        struct Push: Encodable {
            let kind, effort, day: String
            let minutes, revision: Int
            let reviewed: [String:String]
            let requestId: UUID
        }
        struct Receipt: Decodable {
            let title: String
            let handoff: TonalHandoff?
        }
        guard paired, canReviewTonal, !busy, !hasPendingEdits, workout?.plan == plan,
              live?.revision == revision, live?.day == day, !reviewed.isEmpty else {
            throw TrainingIssue("Your plan changed. Review today’s workout again.")
        }
        writing = true
        editID += 1 // Ignore any outstanding reads from before the approval.
        defer { writing = false }
        let id = sessionID, attempt = UUID()
        do {
            let body = Push(kind: plan.kind, effort: plan.effort, day: day, minutes: plan.minutes,
                            revision: revision, reviewed: reviewed, requestId: attempt)
            let receipt: Receipt = try await api.post("/api/tonal/push", body)
            guard id == sessionID else { throw CancellationError() }
            // Keep the receipt visible even if connectivity drops during refresh.
            dashboard?.tonal.handoff = receipt.handoff
            result = nil
            await refresh()
            return receipt.title
        } catch {
            guard id == sessionID else { throw CancellationError() }
            let status = (error as? LockAPIError)?.status ?? 0
            if status == 401 { report(error) }
            else {
                // Keep the rejection even if a different client saved a plan.
                // A lost response is recoverable only for this exact request.
                await refresh()
                if !(400..<500).contains(status), id == sessionID,
                   let receipt = idleHandoff, receipt.requestId == attempt {
                    return receipt.title
                }
            }
            throw error
        }
    }

    func updateHandoff(key: String, dismiss: Bool) async throws {
        guard paired, !busy, !hasPendingEdits, idleHandoff?.key == key else { return }
        writing = true
        editID += 1
        defer { writing = false }
        let id = sessionID
        do {
            if dismiss {
                let _: Ack = try await api.post("/api/tonal/dismiss", ["key": key])
                guard id == sessionID else { throw CancellationError() }
                dashboard?.tonal.handoff = nil
            } else {
                let _: Ack = try await api.post("/api/tonal/sync", [String:String]())
            }
        } catch {
            guard id == sessionID else { throw CancellationError() }
            if (error as? LockAPIError)?.status == 401 { report(error) }
            else { await refresh() }
            throw error
        }
        guard id == sessionID else { throw CancellationError() }
        // A successful sync can have imported an unrelated session. Only the
        // server's matched receipt moves Today into its completed state.
        await refresh()
        if offline { throw TrainingIssue("Reconnect to check for your results.") }
    }

    func swap(from: String, to: String, reason: String, reviewed: LiveWorkout) async throws {
        struct Replacement: Encodable {
            let day: String
            let revision: Int
            let from, to, reason: String
        }
        // A different exercise can still contain an unconfirmed number.
        // Leave the Watch and Live Activity in review mode even if the swap fails.
        guard await begin(preserveEditing: true) else { throw TrainingIssue("Sync the workout and try again.") }
        defer { writing = false }
        guard let live, live.matches(reviewed), workout?.exercises.contains(where: { $0.key == from }) == true else {
            throw TrainingIssue("This workout changed. Review the newer entries before swapping.")
        }
        let request = Replacement(day: live.day, revision: live.revision, from: from, to: to, reason: reason)
        let id = sessionID
        var confirmed = false
        do {
            let _: Ack = try await api.post("/api/swap", request)
            confirmed = true
        } catch let issue as LockAPIError where issue.requestNotSent {
            if id == sessionID { offline = true }
            throw TrainingIssue("No replacement was sent. Cancel to keep logging this exercise offline, or try again when connected.")
        } catch let issue as LockAPIError where issue.status == 409 {
            if id == sessionID { report(issue) }
            throw issue
        } catch let issue as LockAPIError where (400...499).contains(issue.status) {
            throw issue
        } catch {
            // An interrupted reply cannot tell us whether the change committed.
        }
        guard id == sessionID, paired else { throw CancellationError() }
        editID += 1  // Ignore any refresh started while the write was in flight.
        pendingSwap = PendingSwap(from: from, to: to, reason: reason, revision: live.revision, confirmed: confirmed)
        await refresh()
    }

    func modify<T: Encodable>(_ path: String, _ body: T) async {
        guard await begin() else { return }
        defer { writing = false }
        do {
            let _: Ack = try await api.post(path, body)
            await refresh()
        } catch { report(error) }
    }

    func log(notes: String, omitUnchecked: Bool = false) async -> Bool {
        guard await begin() else { return false }
        defer { writing = false }
        guard let workout, let live else { return false }
        do {
            var body = try LogEntry(workout: workout, live: live, notes: notes,
                                    omitUnchecked: omitUnchecked && live.checked > 0)
            let id = unconfirmedLog.flatMap { $0.entry == body ? $0.id : nil } ?? UUID()
            unconfirmedLog = (body, id)
            body.requestId = id
            let receipt: LogReceipt = try await api.confirmedSave("/api/log", body, kind: "workout", id: id)
            unconfirmedLog = nil
            result = WorkoutResult(title: workout.title, entry: body, receipt: receipt)
            finishTracking()
            self.live = nil
            self.workout = nil
            changeID += 1
            await refresh()
            return true
        } catch { report(error); return false }
    }
}

#if os(iOS)
extension TrainingStore {
    static let refreshID = "club.roflix.lockin.widget-refresh"
    static func scheduleWidgetRefresh() {
        let request = BGAppRefreshTaskRequest(identifier: refreshID)
        let now = Date()
        let calendar = Calendar.current
        let hour = calendar.component(.hour, from: now)
        // Ask for morning readiness. The system chooses the delivery time.
        if hour < 6 || hour >= 22 {
            request.earliestBeginDate = calendar.nextDate(after: now, matching: DateComponents(hour: 6, minute: 15),
                                                          matchingPolicy: .nextTime)
        } else { request.earliestBeginDate = now.addingTimeInterval(2 * 3600) }
        try? BGTaskScheduler.shared.submit(request)
    }

    func refreshWidgetInBackground() async {
        guard UIApplication.shared.isProtectedDataAvailable else {
            Self.scheduleWidgetRefresh()
            return
        }
        guard api.retryKeychain() else { WidgetSnapshot.clear(); return }
        Self.scheduleWidgetRefresh()
        guard !tracking, !editing, !busy, !hasPendingEdits else { return }
        // Load the same protected draft as a foreground launch. Never send
        // credentials to the extension or downgrade Keychain protection.
        if !paired { paired = true }
        await activate()
        if paired, !offline { await HealthSync.shared.automaticSync(store: self) }
    }

    func updateWidget() {
        guard paired, let state = dashboard, let workout else { return }
        let recovery = state.recovery
        let hint = recovery.level == "tired" ? "Easy day" : recovery.level == "steady" ? "Steady" : nil
        let sent = idleHandoff.flatMap { $0.status == "sent" ? $0 : nil }
        let snapshot = WidgetSnapshot(updated: Date(), recovery: hint,
            readiness: recovery.readiness.map { Int($0.rounded()) },
            kind: workout.kind, minutes: sent?.minutes ?? workout.minutes,
            title: sent == nil ? workout.title : "Ready on Tonal", weekDone: state.week.done,
            doneToday: sent == nil && state.doneToday, weekStart: state.week.start,
            activeDays: state.week.sessions.map(\.date), today: state.today, onTonal: sent != nil)
        WidgetSnapshot.save(snapshot)
    }
}
#endif

import SwiftUI

private struct SetupState: Decodable {
    struct Sync: Decodable {
        let at: Double
        let ok: Bool
        let imported: Int?
        let error: String?
    }
    struct Tonal: Decodable { let configured: Bool; let status: Sync? }
    struct Bridge: Decodable { let configured: Bool; let viaSnapshot: Bool }
    struct Readings: Decodable { let at: Double; let errors: [String] }
    struct Move: Decodable {
        let key, name, pref: String
        var preferenceLabel: String {
            switch pref {
            case "favorite": "Go-to"
            case "avoid": "Skip"
            default: "Normal"
            }
        }
    }
    struct Group: Decodable { let label: String; let moves: [Move] }
    struct Resting: Decodable { let key, name, until: String }
    let paired: Bool
    let tonal: Tonal
    let ha: Bridge
    let body: Readings?
    let bodyError: String?
    let groups: [Group]
    let benched: [Resting]
}

private func timestamp(_ milliseconds: Double) -> String {
    Date(timeIntervalSince1970: milliseconds / 1000).formatted(date: .abbreviated, time: .shortened)
}

struct SetupScreen: View {
    @EnvironmentObject var store: TrainingStore
    @State private var settings: SetupState?
    @State private var lastRead: Date?
    @State private var offline = false
    @State private var running: Action?
    @State private var result: String?
    @State private var phoneLog = false
    @State private var showTonal = false
    private enum Action { case check, sync, refreshHA }
    private struct Connection: Decodable { let count, custom: Int }
    private struct SyncResult: Decodable { let imported: Int }

    var body: some View {
        TrainingPanes { _ in
            VStack(alignment: .leading, spacing: 14) {
                serverCard
                TrainingProfileCard(settings: true)
                if LocalLogScreen.hasLog {
                    Button { phoneLog = true } label: {
                        let onPad = UIDevice.current.userInterfaceIdiom == .pad
                        SetupLink(title: onPad ? "Open iPad-only log" : "Open phone-only log",
                                  icon: onPad ? "ipad" : "iphone").trainingCard()
                    }.buttonStyle(.plain)
                }
                IntegrationSettings()
                VStack(alignment: .leading, spacing: 8) {
                    Toggle(isOn: Binding(get: { store.allowActivity }, set: store.setLiveActivity)) {
                        Label("Live Activities", systemImage: "waveform.path.ecg").font(.headline)
                    }
                    Text("Show the exercise name, progress and timer on your Lock Screen and Dynamic Island during training.")
                        .font(.subheadline).foregroundStyle(Color.muted)
                    if let message = store.activityMessage { Text(message).font(.footnote).foregroundStyle(.orange) }
                }.trainingCard()
            }
        } secondary: { _ in
            VStack(alignment: .leading, spacing: 14) {
                if let settings {
                    tonalCard(settings.tonal)
                    bridgeCard(settings)
                    NavigationLink {
                        ExercisePreferences()
                    } label: {
                        SetupLink(title: "Exercise preferences", icon: "slider.horizontal.3")
                            .trainingCard()
                    }
                    .buttonStyle(.plain)
                } else if !offline {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
        }
        .background(Color.ink)
        .navigationTitle("Setup")
        .sheet(isPresented: $phoneLog) { LocalLogScreen() }
        .sheet(isPresented: $showTonal, onDismiss: { Task { await load() } }) { GuidedTonalView() }
        .task(id: store.changeID) { await load() }
        .refreshable { await load() }
    }

    private var serverCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Lock In server", systemImage: "server.rack").font(.headline)
                Spacer()
                if offline {
                    Button("Retry") { Task { await load() } }
                } else {
                    Text(store.api.route).font(.subheadline.bold()).foregroundStyle(Color.lime)
                }
            }
            if offline {
                Text("Couldn’t reach the server. Settings may be out of date.").foregroundStyle(.orange)
            } else if let lastRead {
                Text("\(store.syncText) · Settings updated \(lastRead, style: .relative) ago")
                    .font(.subheadline).foregroundStyle(Color.muted)
            }
            if store.hasPendingEdits {
                Text("Sync your workout before making changes.").font(.subheadline).foregroundStyle(.orange)
            }
            if settings?.paired == true {
                Divider()
                NavigationLink {
                    PairedDevices()
                } label: {
                    SetupLink(title: "Paired devices", icon: "iphone.and.arrow.forward")
                }
                .buttonStyle(.plain)
            }
        }
        .trainingCard()
    }

    private func tonalCard(_ tonal: SetupState.Tonal) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Tonal", systemImage: "dumbbell.fill").font(.headline)
                Spacer()
                Text("Unofficial API").kicker()
            }
            if tonal.configured {
                if let status = tonal.status {
                    Text("\(status.ok ? "Last sync" : "Sync failed") · \(timestamp(status.at))")
                        .font(.subheadline).foregroundStyle(status.ok ? Color.muted : Color.orange)
                    if !status.ok, let error = status.error { Text(error).font(.footnote) }
                } else {
                    Text("Ready for the first sync.").foregroundStyle(Color.muted)
                }
                if let result { Text(result).font(.subheadline).foregroundStyle(Color.lime) }
                ViewThatFits(in: .horizontal) {
                    HStack { tonalActions }
                    VStack(alignment: .leading) { tonalActions }
                }
                .disabled(running != nil)
                if tonal.status?.ok == false {
                    Button("Reconnect Tonal") { showTonal = true }.disabled(running != nil || store.hasPendingEdits)
                }
                Divider()
                NavigationLink {
                    CustomMoves()
                } label: {
                    SetupLink(title: "Custom Moves", icon: "list.bullet")
                }
                .buttonStyle(.plain)
            } else {
                Text("Import completed workouts to see your training patterns and previous sets. You can also keep logging without Tonal.")
                    .font(.subheadline).foregroundStyle(Color.muted)
                Button("Connect Tonal") { showTonal = true }
                    .buttonStyle(LimeButton()).disabled(store.hasPendingEdits)
            }
        }
        .trainingCard()
    }

    @ViewBuilder private var tonalActions: some View {
        Button(running == .sync ? "Syncing…" : "Sync now") { perform(.sync) }
            .buttonStyle(.borderedProminent).tint(Color.lime).foregroundStyle(Color.ink)
            .disabled(store.hasPendingEdits)
        Button(running == .check ? "Checking…" : "Check connection") { perform(.check) }
            .buttonStyle(.bordered)
    }

    private func bridgeCard(_ settings: SetupState) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("Home Assistant", systemImage: "house.fill").font(.headline)
            if settings.ha.configured {
                Text("Recovery uses Oura first, then Withings when Oura data is unavailable.")
                    .font(.subheadline).foregroundStyle(Color.muted)
                if let body = settings.body {
                    Text("Readings · \(timestamp(body.at))").font(.subheadline)
                    if let issue = body.errors.first { Text(issue).font(.footnote).foregroundStyle(.orange) }
                }
                if let error = settings.bodyError { Text(error).font(.footnote).foregroundStyle(.orange) }
                Button(running == .refreshHA ? "Refreshing…" : settings.ha.viaSnapshot ? "Reload latest snapshot" : "Refresh readings") {
                    perform(.refreshHA)
                }
                .buttonStyle(.bordered).disabled(running != nil || store.hasPendingEdits)
            } else {
                Text("Connect Home Assistant on the server to use Oura and Withings.")
                    .font(.subheadline).foregroundStyle(Color.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .trainingCard()
    }

    private func load() async {
        do {
            let data: SetupState = try await store.api.get("/api/state")
            guard !Task.isCancelled else { return }
            settings = data
            lastRead = Date()
            offline = false
        } catch {
            guard !Task.isCancelled else { return }
            offline = true
            store.report(error)
        }
    }

    private func perform(_ action: Action) {
        guard running == nil, action == .check || !store.hasPendingEdits else { return }
        running = action
        if action != .refreshHA { result = nil }
        Task {
            defer { running = nil }
            do {
                switch action {
                case .check:
                    let library: Connection = try await store.api.get("/api/tonal/check")
                    result = "Connected · \(library.count) moves · \(library.custom) custom"
                    return
                case .sync:
                    let sync: SyncResult = try await store.api.post("/api/tonal/sync", [String:String]())
                    result = sync.imported == 0 ? "Already up to date." : "Imported \(sync.imported) workout\(sync.imported == 1 ? "" : "s")."
                case .refreshHA:
                    let _: Ack = try await store.api.post("/api/ha/refresh", [String:String]())
                }
                await store.refresh()
            } catch {
                store.report(error)
                if action == .sync { await load() }
            }
        }
    }
}

private struct SetupLink: View {
    let title, icon: String
    var body: some View {
        HStack {
            Label(title, systemImage: icon).font(.headline)
            Spacer()
            Image(systemName: "chevron.right").font(.footnote.bold()).foregroundStyle(Color.muted)
        }
        .frame(minHeight: 44).contentShape(Rectangle())
    }
}

private struct PairedDevices: View {
    private struct Device: Decodable, Identifiable {
        let id, name: String
        let current: Bool
        let created: Double
    }
    private struct PairingCode: Decodable { let code: String }
    @EnvironmentObject var store: TrainingStore
    @Environment(\.scenePhase) private var phase
    @State private var owner = false
    @State private var inviteName = ""
    @State private var newLog: String?
    @State private var devices: [Device] = []
    @State private var loaded = false
    @State private var pending: Device?
    @State private var code: String?
    @State private var expiry = Date.distantPast
    @State private var busy = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 12) {
                    if let code, phase == .active, expiry > Date() {
                        Text(newLog.map { "New log for \($0)" } ?? "Access to this log").font(.headline)
                        Text(newLog == nil ? "Only use this code on your own device. It grants access to this log and its integrations." : "Share this once with the person starting a separate log. They’ll get their own workouts and connections.")
                            .font(.subheadline).foregroundStyle(Color.muted)
                        PairCodeImage(code: code).frame(maxWidth: .infinity)
                        Text(code).font(.system(.largeTitle, design: .monospaced).bold())
                            .tracking(4).foregroundStyle(Color.lime).privacySensitive()
                            .accessibilityLabel(code.map(String.init).joined(separator: " "))
                        Text("Expires in \(expiry, style: .timer)").font(.footnote).monospacedDigit()
                        Button("Hide code") { self.code = nil }
                    } else {
                        Label("Add my device", systemImage: "plus.circle").font(.headline)
                        Text("Scan the QR code or enter eight digits to open this same log. Codes work once for five minutes.")
                            .font(.subheadline).foregroundStyle(Color.muted)
                        Button("Get pairing code") { createCode() }
                            .buttonStyle(LimeButton()).disabled(busy || !loaded)
                        if owner {
                            Divider()
                            Label("Invite someone else", systemImage: "person.badge.plus").font(.headline)
                            Text("They’ll start with an empty log on this server, separate from your history and integrations.")
                                .font(.subheadline).foregroundStyle(Color.muted)
                            TextField("Name for their log", text: $inviteName).textFieldStyle(.roundedBorder)
                            Button("Create invitation") { createCode(for: inviteName.trimmingCharacters(in: .whitespacesAndNewlines)) }
                                .frame(minHeight: 44)
                                .disabled(busy || !loaded || inviteName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || inviteName.count > 40)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .trainingCard()
                ForEach(devices) { device in
                    HStack {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(device.name).font(.headline)
                            if device.current { Text("This device").foregroundStyle(Color.lime) }
                            Text("Added \(timestamp(device.created))").font(.caption).foregroundStyle(Color.muted)
                        }
                        Spacer()
                        Button("Disconnect", role: .destructive) { pending = device }
                            .disabled(busy || (device.current && store.hasPendingEdits)).frame(minHeight: 44)
                    }.trainingCard()
                }
            }
            .frame(maxWidth: 680).padding(18).frame(maxWidth: .infinity)
        }
        .background(Color.ink).navigationTitle("Paired devices")
        .task {
            await load()
            guard store.paired, !Task.isCancelled else { return }
            let log: TrainingLogInfo? = try? await store.api.get("/api/profile")
            owner = log?.owner == true
        }
        .refreshable { await load() }
        .task(id: code) {
            guard code != nil else { return }
            while Date() < expiry && !Task.isCancelled {
                let seconds = min(5, max(0, expiry.timeIntervalSinceNow))
                do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
                if phase == .active && expiry > Date() { await load() }
            }
            if !Task.isCancelled { code = nil }
        }
        .onDisappear { code = nil }
        .alert("Disconnect \(pending?.name ?? "device")?", isPresented: Binding(
            get: { pending != nil }, set: { if !$0 { pending = nil } }
        ), presenting: pending) { device in
            Button("Disconnect", role: .destructive) { revoke(device) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("You’ll need a fresh pairing code to sign in on that device again.")
        }
    }

    private func load() async {
        // SwiftUI can restart the task as the disconnected screen disappears.
        guard store.paired, !Task.isCancelled else { return }
        do {
            let list: [Device] = try await store.api.get("/api/devices")
            guard !Task.isCancelled else { return }
            if code != nil && list.contains(where: { new in !devices.contains { $0.id == new.id } }) { code = nil }
            devices = list
            loaded = true
        } catch { if !Task.isCancelled { store.report(error) } }
    }

    private func createCode(for name: String? = nil) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let deadline = Date().addingTimeInterval(300)
                let response: PairingCode = try await store.api.post(name == nil ? "/api/devices/code" : "/api/profiles", name.map { ["name": $0] } ?? [:])
                newLog = name
                inviteName = ""
                expiry = deadline
                code = response.code
            } catch { store.report(error) }
        }
    }

    private func revoke(_ device: Device) {
        guard !busy, !device.current || !store.hasPendingEdits else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let _: Ack = try await store.api.post("/api/devices/revoke", ["id": device.id])
                if device.current { store.signOut() }
                else { devices.removeAll { $0.id == device.id } }
            } catch { store.report(error) }
        }
    }
}

private struct ExercisePreferences: View {
    @EnvironmentObject var store: TrainingStore
    @State private var settings: SetupState?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Go-to moves come first. Skipped moves stay out unless every move in a group is skipped.")
                    .font(.subheadline).foregroundStyle(Color.muted)
                if store.hasPendingEdits { Text("Sync your workout before changing preferences.").foregroundStyle(.orange) }
                if let settings {
                    if !settings.benched.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Resting").font(.headline)
                            ForEach(settings.benched, id: \.key) { move in
                                HStack {
                                    VStack(alignment: .leading) {
                                        Text(move.name)
                                        Text("Through \(move.until)").font(.caption).foregroundStyle(Color.muted)
                                    }
                                    Spacer()
                                    Button("Resume") { update(move.key) }
                                }
                            }
                        }.trainingCard()
                    }
                    ForEach(settings.groups, id: \.label) { group in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(group.label).font(.headline).foregroundStyle(Color.lime)
                            ForEach(group.moves, id: \.key) { move in
                                HStack {
                                    Text(move.name).accessibilityHidden(true)
                                    Spacer()
                                    Picker("", selection: Binding(
                                        get: { move.pref }, set: { update(move.key, pref: $0) }
                                    )) {
                                        Text("Go-to").tag("favorite")
                                        Text("Normal").tag("normal")
                                        Text("Skip").tag("avoid")
                                    }
                                    .labelsHidden().pickerStyle(.menu).controlSize(.large)
                                    .accessibilityLabel(move.name)
                                    .accessibilityValue(move.preferenceLabel)
                                }
                                .frame(minHeight: 44)
                            }
                        }
                        .trainingCard()
                    }
                }
            }
            .disabled(store.busy || store.hasPendingEdits)
            .frame(maxWidth: 680).padding(18).frame(maxWidth: .infinity)
        }
        .background(Color.ink).navigationTitle("Exercise preferences")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: store.changeID) {
            do { settings = try await store.api.get("/api/state") }
            catch { if !Task.isCancelled { store.report(error) } }
        }
    }

    private func update(_ key: String, pref: String? = nil) {
        guard !store.busy, !store.hasPendingEdits else { return }
        Task {
            if let pref {
                await store.modify("/api/prefs", ["key": key, "pref": pref])
            } else {
                await store.modify("/api/benched/clear", ["key": key])
            }
        }
    }
}

private struct CustomMoves: View {
    private struct Movement: Decodable { let name: String; let custom: Bool }
    private struct Library: Decodable { let movements: [Movement] }
    @EnvironmentObject var store: TrainingStore
    @State private var moves: [Movement]?
    @State private var failed = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Create or edit moves in the Tonal app under Custom → Moves. Lock In checks your library before each send.")
                    .font(.subheadline).foregroundStyle(Color.muted)
                if failed {
                    if moves != nil {
                        Label("Couldn’t refresh. Showing the last loaded library.", systemImage: "exclamationmark.triangle")
                            .font(.subheadline).foregroundStyle(.orange)
                    }
                    Button("Retry") { Task { await load() } }.buttonStyle(.bordered)
                }
                if let moves {
                    if moves.isEmpty {
                        Text("Tonal returned no supported Custom Moves.").trainingCard()
                    } else {
                        ForEach(moves.indices, id: \.self) { i in
                            Label(moves[i].name, systemImage: "dumbbell")
                                .frame(maxWidth: .infinity, alignment: .leading).trainingCard()
                        }
                    }
                } else if !failed {
                    ProgressView("Checking library…").frame(maxWidth: .infinity)
                }
            }
            .frame(maxWidth: 680).padding(18).frame(maxWidth: .infinity)
        }
        .background(Color.ink).navigationTitle("Custom Moves")
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        failed = false
        do {
            let library: Library = try await store.api.get("/api/tonal/library?refresh=1")
            moves = library.movements.filter(\.custom)
        } catch {
            guard !Task.isCancelled else { return }
            failed = true
            store.report(error)
        }
    }
}

private struct TonalPreview: Decodable {
    struct Item: Decodable {
        let key, name: String
        let match: Match?
    }
    struct Match: Decodable {
        let id: MovementID
        let name: String
        let exact: Bool
        let custom: Bool?
    }
    // Tonal returns both integers and strings. The server compares IDs as strings.
    struct MovementID: Decodable {
        let value: String
        init(from decoder: Decoder) throws {
            let box = try decoder.singleValueContainer()
            if let id = try? box.decode(String.self) { value = id }
            else { value = String(try box.decode(Int64.self)) }
        }
    }
    let title: String
    let items: [Item]

    func available(_ item: Item) -> Bool {
        guard let match = item.match, match.exact, !match.id.value.isEmpty else { return false }
        return !items.contains { $0.key != item.key && $0.match?.id.value == match.id.value }
    }

    var reviewed: [String:String]? {
        var ids: [String:String] = [:]
        for item in items {
            guard available(item), ids[item.key] == nil, let match = item.match else { return nil }
            ids[item.key] = match.id.value
        }
        return ids.isEmpty ? nil : ids
    }
}

struct TonalReview: View {
    private struct Review {
        let selection: ReviewedWorkout
        let preview: TonalPreview

        func matches(_ current: Workout?, _ live: LiveWorkout?) -> Bool {
            selection.matches(current, live)
                && Set(preview.items.map(\.key)) == Set(selection.workout.exercises.map(\.key))
        }
    }

    let plan: Plan
    @EnvironmentObject var store: TrainingStore
    @Environment(\.dismiss) private var dismiss
    @State private var review: Review?
    @State private var errorMessage: String?
    @State private var sending = false
    @State private var sent: String?
    @State private var replacement: Exercise?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let sent {
                        // Older servers only return a title. Still show where to find it.
                        Label("Ready on Tonal", systemImage: "checkmark.circle.fill")
                            .font(.title2.bold()).foregroundStyle(Color.lime)
                        Text("On your trainer, open Custom and select “\(sent)”.")
                    } else if let errorMessage {
                        Label("Review needed", systemImage: "exclamationmark.triangle")
                            .font(.headline).foregroundStyle(.orange)
                        Text(errorMessage)
                        if store.idleHandoff != nil {
                            Button("Back to Today") { dismiss() }.buttonStyle(LimeButton())
                        } else {
                            Button("Check again") { Task { await load() } }.buttonStyle(.bordered)
                        }
                    } else if let review {
                        if sending || (store.canReviewTonal && review.matches(store.workout, store.live)) {
                            contents(review)
                        } else {
                            Text("Your workout changed. Return to Today to see the latest plan.")
                            Button("Back to Today") { dismiss() }.buttonStyle(LimeButton())
                        }
                    } else {
                        ProgressView("Checking your Tonal library…").frame(maxWidth: .infinity)
                    }
                }
                .frame(maxWidth: 600, alignment: .leading).padding(18).frame(maxWidth: .infinity)
            }
            .background(Color.ink)
            .navigationTitle("Review for Tonal")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(sent == nil ? "Edit plan" : "Done") { dismiss() }.disabled(sending)
                }
            }
        }
        .interactiveDismissDisabled(sending)
        .task(id: plan) { await load() }
        .sheet(item: $replacement, onDismiss: {
            // Reload and Retry belong to Today. The preview covers both controls.
            if store.conflict || store.pendingSwap != nil { dismiss() }
            else { Task { await load() } }
        }) { item in
            SwapSheet(item: item)
        }
    }

    @ViewBuilder private func contents(_ review: Review) -> some View {
        let workout = review.selection.workout
        let preview = review.preview
        VStack(alignment: .leading, spacing: 6) {
            Text(workout.title).font(.title.bold())
            Text(workout.planSummary()).font(.subheadline.monospacedDigit()).foregroundStyle(Color.muted)
        }
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(workout.blocks.enumerated()), id: \.element.id) { index, block in
                if index > 0 { Divider() }
                ForEach(Array(block.items.enumerated()), id: \.element.id) { position, item in
                    let letter = block.isPair ? (position == 0 ? "A" : "B") : ""
                    exercise(item, label: "\(index + 1)\(letter)", preview: preview)
                }
            }
        }.trainingCard()
        if preview.reviewed == nil {
            Text("A move is missing or duplicated. Swap it here or add it in Tonal under Custom → Moves.")
                .font(.subheadline).foregroundStyle(.orange)
            Button("Check again") { Task { await load() } }.buttonStyle(.bordered)
        } else if store.hasPendingEdits || store.offline {
            Text("Reconnect and sync your workout before saving.").foregroundStyle(.orange)
        } else {
            VStack(alignment: .leading, spacing: 7) {
                Text("All \(workout.exercises.count) moves available").font(.headline).foregroundStyle(Color.lime)
                Text("This saves “\(preview.title)” under Custom. Start on your trainer, where Tonal sets the resistance.")
                    .font(.subheadline).foregroundStyle(Color.muted)
            }
        }
        Button { send(review) } label: {
            Text(sending ? "Saving…" : "Save to Tonal")
        }
        .buttonStyle(LimeButton())
        .disabled(preview.reviewed == nil || sending || store.busy || store.hasPendingEdits || store.offline)
    }

    private func exercise(_ item: Exercise, label: String, preview: TonalPreview) -> some View {
        let mapping = preview.items.first { $0.key == item.key }
        let available = mapping.map { preview.available($0) } ?? false
        let name = available ? mapping?.match?.name ?? item.displayName : item.displayName
        let detail = [item.prescription, item.bench, item.modeLabel].compactMap { $0 }.joined(separator: "  ·  ")
        return HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(label).font(.system(.subheadline, design: .monospaced, weight: .medium))
                .foregroundStyle(available ? Color.muted : Color.orange)
                .frame(minWidth: 25, alignment: .leading)
            VStack(alignment: .leading, spacing: 4) {
                Text(name).font(.headline)
                Text(detail).font(.subheadline.monospacedDigit()).foregroundStyle(Color.muted)
                if !available {
                    TrainingLine {
                        Text("Unavailable").font(.subheadline.bold()).foregroundStyle(.orange)
                    } trailing: {
                        if item.alts?.isEmpty == false {
                            Button("Swap") { replacement = item }.buttonStyle(.bordered)
                                .accessibilityLabel("Swap \(item.displayName)")
                                .disabled(store.busy || store.hasPendingEdits || store.offline)
                        }
                    }
                }
            }
        }
    }

    private func load() async {
        guard !sending, sent == nil else { return }
        errorMessage = nil
        review = nil
        guard let workout = store.workout, let live = store.live,
              workout.plan == plan, store.canReviewTonal else {
            errorMessage = "Your plan changed. Return to Today to review it."
            return
        }
        do {
            let preview: TonalPreview = try await store.api.get("/api/tonal/preview?\(plan.query)")
            guard !Task.isCancelled else { return }
            review = Review(selection: ReviewedWorkout(workout, live: live), preview: preview)
        } catch {
            guard !Task.isCancelled else { return }
            if (error as? LockAPIError)?.status == 401 { store.report(error) }
            errorMessage = error.localizedDescription
        }
    }

    private func send(_ review: Review) {
        guard let reviewed = review.preview.reviewed, review.matches(store.workout, store.live),
              !sending, sent == nil else { return }
        sending = true
        Task {
            defer { sending = false }
            do {
                let title = try await store.saveToTonal(plan: plan, day: review.selection.day,
                                                         revision: review.selection.revision, reviewed: reviewed)
                if store.dashboard?.tonal.handoff != nil { dismiss() }
                else { sent = title }
            } catch {
                let status = (error as? LockAPIError)?.status ?? 0
                let reason = (400..<500).contains(status) ? error.localizedDescription :
                    "Save unconfirmed. Check Custom on Tonal before trying again."
                errorMessage = store.idleHandoff == nil ? reason : reason + " Today shows a different save."
            }
        }
    }
}

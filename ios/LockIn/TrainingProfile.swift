import SwiftUI
import CoreImage.CIFilterBuiltins

struct TrainingLogInfo: Decodable {
    struct Profile: Codable {
        let goal: PhoneProfile.Goal
        let experience: PhoneProfile.Experience
        let equipment: PhoneProfile.Gear
        let minutes: Int
        let completed: Bool
        var editable: Edit {
            Edit(goal: goal, experience: experience, equipment: equipment, minutes: minutes, previous: self)
        }
    }
    // Keep the original choices with this edit, even if Today updates behind the sheet.
    struct Edit: Encodable {
        var goal: PhoneProfile.Goal
        var experience: PhoneProfile.Experience
        var equipment: PhoneProfile.Gear
        var minutes: Int
        let previous: Profile
    }
    struct Recap: Decodable {
        let workouts, sets: Int
        let highlights: [String]
        let next: String
    }
    struct Progress: Decodable {
        let phase: String
        let done, total: Int
    }
    let name: String
    let owner: Bool
    let profile: Profile
    let recap: Recap
    let progress: Progress
}

private struct HistoryHighlights: View {
    let recap: TrainingLogInfo.Recap
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if recap.workouts > 0 {
                Text("What your log shows").font(.headline)
                Text("\(recap.workouts) workouts · \(recap.sets) strength sets").font(.subheadline.bold()).foregroundStyle(Color.lime)
                ForEach(recap.highlights, id: \.self) { Text($0).font(.subheadline) }
            }
            Label(recap.next, systemImage: "arrow.right.circle").font(.subheadline.weight(.medium))
        }
    }
}

struct TrainingProfileCard: View {
    var settings = false
    @EnvironmentObject private var store: TrainingStore
    @State private var info: TrainingLogInfo?
    @State private var showForm = false
    @State private var expanded = false
    @State private var failed = false
    @State private var retry = 0
    @State private var connect = false
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let info, !failed {
                VStack(alignment: .leading, spacing: 10) {
                    Text(info.name).kicker()
                    if info.profile.completed {
                        Text(info.profile.goal.title).font(.headline)
                        Text("\(info.profile.minutes) min · \(info.profile.equipment.title)")
                            .font(.subheadline).foregroundStyle(Color.muted)
                    } else {
                        Text("Make this plan yours").font(.headline)
                        Text("Choose a goal, your experience, equipment and usual workout length. You can adjust today’s session anytime.")
                            .font(.subheadline).foregroundStyle(Color.muted)
                    }
                    Button { showForm = true } label: {
                        Text(info.profile.completed ? "Edit training preferences" : "Personalize my plan")
                            .frame(minHeight: 44).contentShape(Rectangle())
                    }.disabled(store.hasPendingEdits)
                    if !settings {
                        if info.progress.phase == "syncing" {
                            ImportProgress(progress: info.progress)
                        } else if info.recap.workouts > 0 {
                            DisclosureGroup("Training recap", isExpanded: $expanded) {
                                HistoryHighlights(recap: info.recap).padding(.top, 8)
                            }
                        }
                        if !store.tonalConfigured && info.profile.equipment != .bodyweight {
                            Button("Bring in my Tonal history") { connect = true }
                                .frame(minHeight: 44).disabled(store.hasPendingEdits)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .trainingCard()
            } else if failed {
                Text("Couldn’t load your current preferences.").foregroundStyle(.orange)
                Button {
                    info = nil
                    failed = false
                    retry += 1
                } label: {
                    Text("Retry training preferences").frame(minHeight: 44)
                }
            } else {
                ProgressView("Loading training preferences…").font(.subheadline)
                    .frame(maxWidth: .infinity).padding(.vertical)
            }
        }
        .sheet(isPresented: $showForm) {
            if let info {
                ProfileEditor(profile: info.profile.editable) { updated in
                    self.info = updated
                    failed = false
                }
            }
        }
        .sheet(isPresented: $connect) { GuidedTonalView() }
        .task(id: [store.changeID, retry]) { await load() }
    }
    private func load() async {
        do {
            repeat {
                let log: TrainingLogInfo = try await store.api.get("/api/profile")
                try Task.checkCancellation()
                info = log
                failed = false
                guard log.progress.phase == "syncing", !settings else { return }
                try await Task.sleep(for: .seconds(2))
            } while !Task.isCancelled
        } catch { if !Task.isCancelled { failed = true } }
    }
}

private struct ProfileEditor: View {
    @EnvironmentObject private var store: TrainingStore
    @Environment(\.dismiss) private var dismiss
    @State var profile: TrainingLogInfo.Edit
    let onSave: (TrainingLogInfo) -> Void
    @State private var saving = false
    @State private var errorText: String?
    @State private var outdated = false
    private var action: String {
        if outdated { return saving ? "Loading preferences…" : "Review latest" }
        return saving ? "Saving…" : "Save my plan"
    }
    var body: some View {
        NavigationStack {
            Form {
                Section("What are you training for?") {
                    Picker("Goal", selection: $profile.goal) {
                        ForEach(PhoneProfile.Goal.allCases, id: \.self) { Text($0.title).tag($0) }
                    }
                    Picker("Experience", selection: $profile.experience) {
                        ForEach(PhoneProfile.Experience.allCases, id: \.self) { Text($0.title).tag($0) }
                    }
                }.disabled(saving || outdated)
                Section {
                    Picker("Equipment", selection: $profile.equipment) {
                        ForEach(PhoneProfile.Gear.allCases, id: \.self) { Text($0.title).tag($0) }
                    }
                    Picker("Usual length", selection: $profile.minutes) {
                        ForEach([20,45,60], id: \.self) { Text("\($0) min").tag($0) }
                    }.pickerStyle(.segmented)
                } header: { Text("Your usual setup") } footer: {
                    Text("These choices apply across the devices paired to this log. Finish your active workout before changing them.")
                }.disabled(saving || outdated)
                if let errorText { Text(errorText).foregroundStyle(.orange) }
                Button(action) { save() }
                    .buttonStyle(LimeButton()).disabled(saving || (!outdated && store.hasPendingEdits))
            }
            .navigationTitle("Training preferences").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Cancel") { dismiss() }.disabled(saving) }
        }.interactiveDismissDisabled(saving)
    }
    private func save() {
        guard !saving else { return }
        saving = true
        errorText = nil
        Task {
            defer { saving = false }
            do {
                if outdated {
                    let latest: TrainingLogInfo = try await store.api.get("/api/profile")
                    profile = latest.profile.editable
                    outdated = false
                    onSave(latest)
                    await store.refresh()
                    return
                }
                let result: TrainingLogInfo = try await store.api.post("/api/profile", profile)
                onSave(result)
                await store.refresh()
                dismiss()
            } catch {
                if (error as? LockAPIError)?.status == 412 { outdated = true }
                errorText = error.localizedDescription
            }
        }
    }
}

private struct ImportProgress: View {
    let progress: TrainingLogInfo.Progress
    var body: some View {
        if progress.total > 0 {
            ProgressView("Importing workouts · \(progress.done) of \(progress.total)",
                         value: Double(min(progress.done, progress.total)), total: Double(progress.total))
        } else {
            ProgressView("Checking completed workouts…")
        }
    }
}

struct GuidedTonalView: View {
    @EnvironmentObject private var store: TrainingStore
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var password = ""
    @State private var connecting = false
    @State private var connected = false
    @State private var count = 0
    @State private var log: TrainingLogInfo?
    @State private var errorText: String?
    @State private var retry = 0
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if connected {
                        Label("Connected · \(count) moves", systemImage: "checkmark.circle.fill").foregroundStyle(Color.lime)
                        if let log {
                            if log.progress.phase == "syncing" {
                                ImportProgress(progress: log.progress)
                                Text("You can close this screen. Your server will finish the import.").foregroundStyle(Color.muted)
                            } else if log.progress.phase == "failed" {
                                Text("Import paused. Use Sync now in Setup to try again. Existing workouts are safe.").foregroundStyle(.orange)
                            } else {
                                HistoryHighlights(recap: log.recap)
                                Button("Done") { dismiss() }.buttonStyle(LimeButton())
                            }
                        } else if errorText == nil {
                            ProgressView("Checking your history…")
                        }
                    } else {
                        Text("Use your past sets to plan your next workout. Lock In imports completed workouts through Tonal’s unofficial API.")
                        VStack(spacing: 14) {
                            TextField("Tonal email", text: $email).keyboardType(.emailAddress)
                                .textInputAutocapitalization(.never).autocorrectionDisabled().textContentType(.username)
                            Divider()
                            SecureField("Tonal password", text: $password).textContentType(.password)
                        }.trainingCard().privacySensitive().disabled(connecting)
                        Text("Only continue if you trust this Lock In server. It sends your login to Tonal over HTTPS, discards the password and keeps session tokens for future imports. Sending a workout requires separate confirmation.")
                            .font(.subheadline).foregroundStyle(Color.muted)
                        Button(connecting ? "Verifying…" : "Connect and import") { connect() }
                            .buttonStyle(LimeButton()).disabled(connecting || email.isEmpty || password.isEmpty || store.hasPendingEdits)
                    }
                    if let errorText {
                        Text(errorText).foregroundStyle(.orange)
                        if connected { Button("Check again") { retry += 1 } }
                    }
                }.frame(maxWidth: 560, alignment: .leading).padding(20).frame(maxWidth: .infinity)
            }
            .background(Color.ink)
            .navigationTitle(connected ? "Tonal history" : "Connect Tonal").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Close") { dismiss() }.disabled(connecting) }
        }
        .interactiveDismissDisabled(connecting)
        .task(id: retry) {
            guard connected else { return }
            errorText = nil
            do {
                repeat {
                    let info: TrainingLogInfo = try await store.api.get("/api/profile")
                    try Task.checkCancellation()
                    log = info
                    if info.progress.phase != "syncing" { await store.refresh(); return }
                    try await Task.sleep(for: .seconds(1))
                } while !Task.isCancelled
            } catch { if !Task.isCancelled { errorText = "Couldn’t check progress. The import may still be running." } }
        }
    }
    private struct Connected: Decodable { let count: Int }
    private func connect() {
        guard !connecting else { return }
        connecting = true
        errorText = nil
        let login = ["email":email.trimmingCharacters(in: .whitespacesAndNewlines), "password":password]
        password = ""
        Task {
            defer { connecting = false }
            do {
                let response: Connected = try await store.api.post("/api/tonal/connect", login)
                count = response.count
                email = ""
                connected = true
                retry += 1
                await store.refresh()
            } catch { errorText = error.localizedDescription }
        }
    }
}

struct PairCodeImage: View {
    let code: String
    private var qr: UIImage? {
        guard let link = PairInvite.link(for: code) else { return nil }
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(link.utf8)
        filter.correctionLevel = "M"
        guard let source = filter.outputImage, let output = CIContext().createCGImage(source, from: source.extent) else { return nil }
        return UIImage(cgImage: output)
    }
    var body: some View {
        if let qr {
            Image(uiImage: qr).interpolation(.none).resizable().scaledToFit()
                .frame(maxWidth: 176).padding(24).background(.white).clipShape(RoundedRectangle(cornerRadius: 10))
                .accessibilityHidden(true).privacySensitive()
        }
    }
}

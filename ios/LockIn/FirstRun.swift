import Foundation
import Combine

// The scanner only fills the code field. Never follow a scanned URL or use it
// as the server address. LockAPI owns the connection and Keychain credential.
enum PairInvite {
    static func typedDigits(_ input: String) -> String {
        let digits = input.filter { !$0.isWhitespace && $0 != "-" }
        guard digits.count <= 8, digits.allSatisfy({ $0.isASCII && $0.isNumber }) else { return "" }
        return digits
    }

    static func completeDigits(_ input: String) -> String? {
        let digits = typedDigits(input)
        return digits.count == 8 ? digits : nil
    }

    // Both directions use the server this build already connects to. A scan
    // can supply the eight digits only. It cannot choose an address.
    private static let configuredHost = Bundle.main.object(forInfoDictionaryKey: "WANHost") as? String

    private static func prefix(for host: String?) -> String? {
        guard let host, !host.isEmpty,
              let parts = URLComponents(string: "https://\(host)"),
              let name = parts.host, !name.isEmpty, parts.user == nil, parts.password == nil,
              parts.path.isEmpty, parts.query == nil, parts.fragment == nil else { return nil }
        let port = parts.port.flatMap { $0 == 443 ? nil : ":\($0)" } ?? ""
        return "https://\(name.lowercased())\(port)/#pair="
    }

    static func link(for code: String, host: String? = configuredHost) -> String? {
        guard let prefix = prefix(for: host), code.utf8.count == 8, typedDigits(code) == code else { return nil }
        return prefix + code
    }

    static func code(in text: String, host: String? = configuredHost) -> String? {
        guard let prefix = prefix(for: host), text.hasPrefix(prefix) else { return nil }
        let digits = text.dropFirst(prefix.count)
        guard digits.utf8.count == 8, digits.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
        return String(digits)
    }
}

struct PhoneProfile: Codable {
    enum Goal: String, Codable, CaseIterable {
        case strength, consistency, conditioning
        var title: String {
            switch self {
            case .strength: "Build strength"
            case .consistency: "Build a habit"
            case .conditioning: "Improve conditioning"
            }
        }
    }
    enum Experience: String, Codable, CaseIterable {
        case new, regular, advanced
        var title: String {
            switch self {
            case .new: "Just starting"
            case .regular: "Train regularly"
            case .advanced: "Advanced"
            }
        }
    }
    enum Gear: String, Codable, CaseIterable {
        case full, noBench, bodyweight
        var title: String {
            switch self {
            case .full: "Full gym with bench"
            case .noBench: "Gym without bench"
            case .bodyweight: "Bodyweight only"
            }
        }
    }
    var goal = Goal.strength
    var experience = Experience.new
    var minutes = 20
    var equipment = Gear.full
    var effort: String { experience == .new || goal == .consistency ? "easy" : "normal" }
    var kind: String { goal == .conditioning && equipment != .bodyweight ? "AERO" : "LIFT" }
}

enum Starter {
    static func load(from url: URL) throws -> [Workout] {
        try JSONDecoder().decode([Workout].self, from: Data(contentsOf: url))
    }

    static let catalog: [Workout] = {
        guard let url = Bundle.main.url(forResource: "Starters", withExtension: "json") else { return [] }
        return (try? load(from: url)) ?? []
    }()

    static func plan(for profile: PhoneProfile, kind: String? = nil, in plans: [Workout] = catalog) -> Workout? {
        let selection = Plan(kind: kind ?? profile.kind, minutes: profile.minutes, effort: profile.effort)
        return plans.first { $0.equipment == profile.equipment.rawValue && $0.plan == selection }
    }
}

// Phone-only data never enters TrainingStore, its sync queue, widgets or Health.
struct PhoneDraft: Codable {
    let workout: Workout
    var live = LiveWorkout(day: "", revision: 0, draft: [:])
    var restEnd: Date?
    var restSeconds = 0
    var intervals: [String: WorkoutTiming]?
    var currentIntervalID: String?

    var currentInterval: Exercise? {
        guard let intervals else { return nil }
        return workout.exercises.first { $0.id == currentIntervalID && intervals[$0.id] != nil }
    }

    mutating func toggleInterval(_ item: Exercise, now: Date = .now) {
        var clocks = intervals ?? [:]
        var timing = clocks[item.id] ?? WorkoutTiming()
        guard timing.remaining(for: item, now: now) > 0 else { return }
        // Viewing a different exercise leaves the clock alone. Only starting
        // another round pauses the current one, even for two Aero Pull blocks.
        if timing.intervalEnd == nil {
            for other in workout.exercises where other.id != item.id && clocks[other.id]?.intervalEnd != nil {
                clocks[other.id]?.toggle(other, now: now)
            }
            restEnd = nil
        }
        timing.toggle(item, now: now)
        clocks[item.id] = timing
        currentIntervalID = item.id
        intervals = clocks
    }

    mutating func extendRest(now: Date = .now) {
        guard let end = restEnd else { return }
        restEnd = max(now, end).addingTimeInterval(15)
        restSeconds = (end > now ? restSeconds : 0) + 15
    }

    mutating func resetInterval(_ item: Exercise) {
        intervals?[item.id] = nil
        if currentIntervalID == item.id { currentIntervalID = nil }
    }

    mutating func record(_ row: SetEntry, for item: Exercise, at index: Int, now: Date = Date()) throws {
        guard workout.exercises.contains(where: { $0.id == item.id }),
              (0..<item.rowCount).contains(index) else { throw TrainingIssue("Reopen the current workout.") }
        let wasDone = live.rows(for: item)[index].done
        var next = live
        next.set(row, for: item, at: index)
        _ = try LogEntry(workout: workout, live: next, notes: "", omitUnchecked: true)
        live = next
        resetInterval(item)
        if !row.done { restEnd = nil }
        else if !wasDone {
            let seconds = workout.following(item, at: index, in: live).rest
            if seconds > 0, let active = currentInterval, intervals?[active.id]?.intervalEnd != nil {
                intervals?[active.id]?.toggle(active, now: now)
                currentIntervalID = nil
            }
            restSeconds = seconds
            restEnd = seconds > 0 ? now.addingTimeInterval(Double(seconds)) : nil
        }
    }
}

struct PhoneSession: Identifiable, Codable {
    struct Movement: Codable, Identifiable {
        let id, key, name: String
        let entries: [SetEntry]
        let interval: String?
        let perSide: Bool
        var summary: String {
            interval ?? entries.map { $0.descriptionText + (perSide ? " per side" : "") }.joined(separator: "  ·  ")
        }
    }
    let id: UUID
    let date: Date
    let title, kind: String
    let minutes, reps, rounds: Int
    let volume: Double
    let movements: [Movement]
    var count: Int { movements.reduce(0) { $0 + $1.entries.count } }

    var totals: String {
        var parts = ["\(minutes) min plan"]
        if reps > 0 { parts.append("\(reps) reps") }
        if volume > 0 { parts.append(volume.weightText + " lb lifted") }
        if rounds > 0 { parts.append("\(rounds) rounds") }
        return parts.joined(separator: " · ")
    }

    init(_ draft: PhoneDraft) throws {
        let checked = try LogEntry(workout: draft.workout, live: draft.live, notes: "")
        guard !checked.sets.isEmpty else { throw TrainingIssue("Log a set first.") }
        id = UUID()
        date = Date()
        let result = WorkoutResult(title: draft.workout.title, entry: checked, receipt: LogReceipt(celebration: nil))
        title = result.title
        kind = draft.workout.kind
        volume = result.volume
        reps = result.reps
        rounds = result.rounds
        minutes = draft.workout.minutes
        movements = draft.workout.exercises.compactMap { item in
            let entries = draft.live.rows(for: item).filter(\.done)
            guard !entries.isEmpty else { return nil }
            return Movement(id: item.id, key: item.key, name: item.displayName, entries: entries,
                            interval: item.aero == true ? item.prescription : nil, perSide: item.perSide == true)
        }
    }
}

private extension SetEntry {
    var descriptionText: String {
        let weight = w.flatMap { $0.isEmpty ? nil : $0 + " lb × " } ?? ""
        return weight + (r ?? "") + (r == "1" ? " rep" : " reps")
    }
}

struct PhoneLog: Codable {
    var profile: PhoneProfile
    var draft: PhoneDraft?
    var history: [PhoneSession] = []

    var nextKind: String {
        profile.kind == "AERO" && history.first?.kind == "AERO" ? "LIFT" : profile.kind
    }

    mutating func finish() throws {
        guard let draft else { throw TrainingIssue("There’s no active workout.") }
        history.insert(try PhoneSession(draft), at: 0)
        self.draft = nil
    }
}

@MainActor final class PhoneStore: ObservableObject {
    nonisolated static let location = URL.applicationSupportDirectory
        .appending(path: "PhoneOnly", directoryHint: .isDirectory).appending(path: "Training.json")
    private let url: URL
    @Published private(set) var log: PhoneLog?
    @Published private(set) var unreadable = false
    @Published var warning: String?

    init(url: URL = PhoneStore.location) {
        self.url = url
        load()
    }

    func load() {
        do {
            log = try JSONDecoder().decode(PhoneLog.self, from: Data(contentsOf: url))
            unreadable = false
        } catch CocoaError.fileReadNoSuchFile {
            unreadable = false
        } catch {
            // A locked or unreadable log is never replaced with an empty one.
            unreadable = true
        }
    }

    // Commit the protected copy before acknowledging changes in the UI.
    @discardableResult func save(_ next: PhoneLog) -> Bool {
        guard !unreadable else { return false }
        do {
            var directory = url.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try directory.setResourceValues(values)
            try JSONEncoder().encode(next).write(to: url, options: [.atomic, .completeFileProtection])
            log = next
            return true
        } catch {
            warning = "Couldn’t save this change. Unlock your device and check available storage, then try again."
            return false
        }
    }

    @discardableResult func update(_ edit: (inout PhoneLog) throws -> Void) -> Bool {
        guard var next = log else { return false }
        do {
            try edit(&next)
            return save(next)
        } catch {
            warning = error.localizedDescription
            return false
        }
    }
}

#if os(iOS)
import SwiftUI
import VisionKit
import AVFoundation

private enum PhoneRoute: Hashable { case pair, practice, profile, training, history, saved }

// Used both as the unpaired root and a dedicated sheet inside linked Setup.
struct LocalLogScreen: View {
    static var hasLog: Bool { FileManager.default.fileExists(atPath: PhoneStore.location.path) }
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.verticalSizeClass) private var heightClass
    @EnvironmentObject private var shared: TrainingStore
    @StateObject private var phone = PhoneStore()
    @State private var path: [PhoneRoute] = []
    @State private var minutes = 20
    @State private var alternateKind: String?

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if phone.unreadable {
                    ContentUnavailableView {
                        Label("Can’t open this log", systemImage: "lock")
                    } description: {
                        Text("Unlock your device and try again. Your saved log hasn’t been changed.")
                    } actions: {
                        Button("Try again") { phone.load() }
                        if !shared.paired { pairButton }
                    }
                } else if let log = phone.log {
                    home(log)
                } else {
                    welcome
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.ink)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Wordmark() }
                ToolbarItem(placement: .topBarTrailing) {
                    if shared.paired {
                        Button("Done") { dismiss() }
                    } else if phone.log != nil {
                        Button("Pair device") { path.append(.pair) }
                    }
                }
            }
            .navigationDestination(for: PhoneRoute.self) { route in
                switch route {
                case .pair: PairScreen()
                case .practice:
                    Practice(minutes: $minutes, create: { path.append(.profile) },
                             pair: shared.paired ? nil : { path.append(.pair) })
                        .background(Color.ink).navigationBarTitleDisplayMode(.inline)
                case .profile:
                    PhoneSetup(profile: phone.log?.profile ?? PhoneProfile(minutes: minutes),
                               creating: phone.log == nil) { profile in
                        var log = phone.log ?? PhoneLog(profile: profile)
                        log.profile = profile
                        if phone.save(log) {
                            alternateKind = nil
                            path.removeAll()
                        }
                    }
                case .training:
                    PhoneTraining(phone: phone) {
                        alternateKind = nil
                        path = [.saved]
                    }
                case .history, .saved:
                    PhoneHistory(phone: phone, justSaved: route == .saved)
                }
            }
        }
        .preferredColorScheme(.dark).tint(.lime)
        .warningAlert("On this device", message: $phone.warning)
    }

    private var welcome: some View {
        TrainingPanes(spacing: 16) { split in
            VStack(alignment: .leading, spacing: 12) {
                Text("Your workouts").kicker()
                Text("How do you want to start?").introTitle()
                if !typeSize.isAccessibilitySize, split || heightClass != .compact,
                   let moves = Starter.plan(for: PhoneProfile(experience: .regular, minutes: minutes))?.blocks.first(where: \.isPair)?.items {
                    PracticeArt(items: moves, active: nil, split: split, preview: true)
                }
            }
        } secondary: { split in
            VStack(alignment: .leading, spacing: 12) {
                if split { Text("Choose a log or practice").kicker() }
                if !shared.paired {
                    choice("Use my existing log", "Sync across devices with a QR code or eight digits.", route: .pair, primary: true)
                }
                choice("Start fresh", "Keep your workouts on this device only.", route: .profile, primary: shared.paired)
                choice("Try a sample workout", "Practice two sets without saving anything.", route: .practice)
                Text("Local and paired logs keep separate histories.")
                    .font(.footnote).foregroundStyle(Color.muted).padding(.top, 4)
            }
        }
    }

    private func choice(_ title: String, _ detail: String, route: PhoneRoute, primary: Bool = false) -> some View {
        Button { path.append(route) } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(.headline.bold())
                    Text(detail).font(.subheadline).foregroundStyle(primary ? Color.ink.opacity(0.8) : Color.muted)
                }.frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "arrow.right").font(.headline)
            }
            .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            .foregroundStyle(primary ? Color.ink : Color.white).padding(16)
            .background(primary ? Color.lime : Color.panel, in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(primary ? Color.clear : Color.rule))
            .contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityLabel(title).accessibilityHint(detail)
    }

    private var pairButton: some View {
        Button { path.append(.pair) } label: {
            Label("Pair with a private log", systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity, minHeight: 44)
        }
    }

    private func home(_ log: PhoneLog) -> some View {
        let kind = alternateKind ?? log.nextKind
        let plan = log.draft?.workout ?? Starter.plan(for: log.profile, kind: kind)
        return TrainingPanes(spacing: 16) { _ in
            VStack(alignment: .leading, spacing: 16) {
                Label("On this device only", systemImage: "lock.fill").kicker()
                TrainingLine {
                    Text(log.draft == nil ? "Your plan" : "In progress").introTitle()
                } trailing: {
                    Button { path.append(.history) } label: {
                        Label("History", systemImage: "clock.arrow.circlepath").font(.headline).frame(minHeight: 44)
                    }
                }
                if log.draft == nil && log.profile.equipment != .bodyweight {
                    Picker("Workout", selection: Binding(get: { kind }, set: { alternateKind = $0 })) {
                        Text("Lift").tag("LIFT")
                        Text("Aero").tag("AERO")
                    }.pickerStyle(.segmented)
                }
                if let plan {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(plan.title).font(.title2.bold())
                        Text("\(plan.minutes) min · \(plan.exercises.count) exercises · \(plan.effort == "easy" ? "Easy" : "Standard")")
                            .foregroundStyle(Color.muted)
                        if let draft = log.draft {
                            ProgressView(value: Double(draft.live.checked), total: Double(plan.count)).tint(.lime)
                            Text("\(draft.live.checked) of \(plan.count) complete").kicker()
                        }
                    }
                    Button(log.draft == nil ? "Start workout" : "Resume workout") {
                        if log.draft != nil || phone.update({ $0.draft = PhoneDraft(workout: plan) }) {
                            path.append(.training)
                        }
                    }.buttonStyle(LimeButton())
                } else {
                    Text("This plan is unavailable. Choose another workout in preferences.").foregroundStyle(.orange)
                }
                Button { path.append(.profile) } label: {
                    Label(log.profile.equipment.title + " · Preferences", systemImage: "slider.horizontal.3")
                        .font(.subheadline.weight(.medium)).frame(minHeight: 44)
                }
            }
        } secondary: { _ in
            VStack(alignment: .leading, spacing: 16) {
                if let plan {
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(plan.blocks) { block in
                            if block.isPair { Text("Superset").kicker() }
                            ForEach(block.items) { item in
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(item.displayName).font(.headline)
                                    Text(item.prescription).font(.subheadline).foregroundStyle(Color.muted)
                                }
                            }
                            if block.id != plan.blocks.last?.id { Divider() }
                        }
                    }.trainingCard()
                }
                Text("Only this device holds your log. Deleting the app removes it. Pairing keeps this history separate.")
                    .font(.footnote).foregroundStyle(Color.muted)
            }
        }
    }
}

private extension Text {
    func introTitle() -> some View {
        font(.largeTitle.bold()).tracking(-1.2).fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
    }
}

private struct PhoneSetup: View {
    @State var profile: PhoneProfile
    let creating: Bool
    let save: (PhoneProfile) -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Label("On this device only", systemImage: "lock.fill").kicker()
                Text(creating ? "Make it yours" : "Preferences").introTitle()
                Text(creating ? "Start with an empty history on this device. Pairing later keeps this log separate." :
                        "Changes apply to your next workout. Any workout in progress keeps its current plan.")
                    .foregroundStyle(Color.muted)
                VStack(alignment: .leading, spacing: 12) {
                    choice("Goal", values: PhoneProfile.Goal.allCases, title: \.title, selection: $profile.goal)
                    Divider()
                    choice("Experience", values: PhoneProfile.Experience.allCases, title: \.title, selection: $profile.experience)
                    Divider()
                    choice("Equipment", values: PhoneProfile.Gear.allCases, title: \.title, selection: $profile.equipment)
                    Divider()
                    Text("Time").kicker()
                    DurationChoices(minutes: $profile.minutes)
                }.trainingCard()
                Text(explanation).font(.subheadline).foregroundStyle(Color.muted)
                Button(creating ? "Create my private log" : "Save preferences") { save(profile) }.buttonStyle(LimeButton())
                if creating {
                    Text("This log stays on this device, outside cloud backups. Deleting the app removes its history.")
                        .font(.footnote).foregroundStyle(Color.muted)
                }
            }.frame(maxWidth: 520).padding(20).frame(maxWidth: .infinity)
        }.background(Color.ink).navigationBarTitleDisplayMode(.inline)
    }

    private var explanation: String {
        let kind = profile.equipment == .bodyweight ? "Bodyweight" : profile.kind == "AERO" ? "Aero" : "Lift"
        let volume = profile.effort == "easy" ? "a shorter set list" : "the standard set list"
        return "Your starting plan is \(kind) with \(volume)."
    }

    private func choice<T: Hashable>(_ label: String, values: [T], title: KeyPath<T, String>,
                                      selection: Binding<T>) -> some View {
        Menu {
            Picker(label, selection: selection) {
                ForEach(values, id: \.self) { value in Text(value[keyPath: title]).tag(value) }
            }
        } label: {
            TrainingLine {
                Text(label).font(.headline).foregroundStyle(.white)
            } trailing: {
                HStack {
                    Text(selection.wrappedValue[keyPath: title])
                    Image(systemName: "chevron.up.chevron.down").font(.caption)
                }
            }.frame(minHeight: 44)
        }
    }
}

private struct DurationChoices: View {
    @Binding var minutes: Int
    var body: some View {
        HStack(spacing: 6) {
            ForEach([20, 45, 60], id: \.self) { value in
                let chosen = minutes == value
                Button { minutes = value } label: {
                    Text("\(value) min").font(.headline.monospacedDigit()).minimumScaleFactor(0.75)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(chosen ? Color.ink : .white)
                        .background(chosen ? Color.lime : .clear, in: RoundedRectangle(cornerRadius: 11))
                }.accessibilityAddTraits(chosen ? .isSelected : [])
            }
        }.padding(4).background(Color.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 15))
            .sensoryFeedback(.selection, trigger: minutes)
    }
}

// Practice has its own transient state and never calls either store.
private struct Practice: View {
    private enum Step: Hashable {
        case start, entry(Int, editing: Bool), review, finish
        var index: Int? {
            if case let .entry(index, _) = self { return index }
            return nil
        }
    }
    @Binding var minutes: Int
    let create: () -> Void
    let pair: (() -> Void)?
    @State private var step = Step.start
    @State private var sample: [SetEntry] = []
    @State private var pendingEntry: SetEntry?
    @State private var deadline = Date()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let profile = PhoneProfile(experience: .regular, minutes: minutes)
        if let workout = Starter.plan(for: profile), let moves = workout.blocks.first(where: \.isPair)?.items {
            TrainingPanes(spacing: 16) { split in
                VStack(alignment: .leading, spacing: 16) {
                    heading(moves)
                    if step == .start { DurationChoices(minutes: $minutes) }
                    PracticeArt(items: moves, active: step.index, split: split)
                }
            } secondary: { _ in
                VStack(alignment: .leading, spacing: 16) {
                    switch step {
                    case .start:
                        Text("Practice 2 of \(workout.exercises.count) exercises").kicker()
                        ForEach(0..<2, id: \.self) { i in
                            HStack(spacing: 12) {
                                Text(i == 0 ? "A" : "B").font(.caption.bold()).foregroundStyle(Color.lime)
                                    .frame(width: 28, height: 28).background(Color.lime.opacity(0.10), in: Circle())
                                Text(moves[i].displayName).font(.headline)
                            }
                        }
                        Text("Try two sets with sample numbers. No equipment or account needed.")
                            .foregroundStyle(Color.muted).font(.subheadline)
                        Button {
                            sample = minutes == 20 ? [SetEntry(w: "45", r: "8"), SetEntry(w: "30", r: "10")] :
                                [SetEntry(w: "15", r: "10"), SetEntry(w: "20", r: "10")]
                            step = .entry(0, editing: false)
                        } label: {
                            Label("Try a sample set", systemImage: "play.fill")
                        }.buttonStyle(LimeButton())
                    case let .entry(i, editing):
                        Text(editing ? "Change either sample number, then save to return to your review." :
                                i == 0 ? "Log one set of each exercise, then rest. Adjust the sample numbers to try it." :
                                "Your first set is in. Log this one to start the rest timer.").foregroundStyle(Color.muted)
                        NumberEntry(original: sample[i], pending: $pendingEntry, bodyweight: false, sample: true,
                                    button: editing ? "Save changes" : "Log sample set") { row in
                            pendingEntry = nil
                            sample[i] = row
                            if editing { step = .review }
                            else if i == 0 { step = .entry(1, editing: false) }
                            else {
                                deadline = Date().addingTimeInterval(Double(moves[i].rest))
                                step = .review
                            }
                        }
                        Text(editing ? "Only this preview changes." : i == 0 ? "Next · " + moves[1].displayName : "Next · Rest timer")
                            .font(.footnote).foregroundStyle(Color.muted).frame(maxWidth: .infinity)
                    case .review:
                        Countdown(deadline: deadline, length: moves[1].rest)
                        Text("Tap a set to edit").kicker()
                        ForEach(0..<2, id: \.self) { i in
                            Button {
                                step = .entry(i, editing: true)
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(moves[i].displayName).font(.headline).foregroundStyle(.white)
                                        Text(sample[i].descriptionText).foregroundStyle(Color.muted)
                                    }
                                    Spacer()
                                    Image(systemName: "pencil")
                                }.frame(minHeight: 44).contentShape(Rectangle())
                            }
                        }
                        Button("Finish practice") { step = .finish }.buttonStyle(LimeButton())
                    case .finish:
                        summary
                        Text("Your two sample sets stay out of your workout history.")
                            .foregroundStyle(Color.muted)
                        Button("Start a device-only log", action: create).buttonStyle(LimeButton())
                        if let pair { Button("Pair with a private log", action: pair).frame(maxWidth: .infinity, minHeight: 44) }
                        Button("Try another plan") { step = .start }.frame(maxWidth: .infinity, minHeight: 44)
                    }
                }
            }
            .id(step)
            .scrollDismissesKeyboard(.interactively)
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: step)
        } else {
            ContentUnavailableView {
                Label("Practice unavailable", systemImage: "dumbbell")
            } actions: {
                Button("Start a device-only log", action: create)
            }
        }
    }

    @ViewBuilder private func heading(_ items: [Exercise]) -> some View {
        switch step {
        case .start:
            Text("Sample workout").kicker()
            Text("How much time do you have?").introTitle()
        case let .entry(i, editing):
            HStack {
                Button {
                    pendingEntry = nil
                    step = editing ? .review : i == 0 ? .start : .entry(0, editing: false)
                } label: {
                    Label(editing ? "Review" : i == 0 ? "Plan" : "First set", systemImage: "arrow.left").frame(minHeight: 44)
                }
                Spacer()
                Text("Sample data").kicker()
            }
            ProgressView(value: Double(i + 1), total: 2).tint(.lime)
            Text("\(editing ? "Edit" : "Practice") set \(i + 1) of 2").kicker()
            Text(items[i].displayName).introTitle()
        case .review:
            Text("Practice round").kicker()
            Text("Both sets logged.").introTitle()
        case .finish:
            Text("Practice complete").kicker()
            Text("Where should your log live?").introTitle()
        }
    }

    private var summary: some View {
        let reps = sample.reduce(0) { $0 + (Int($1.r ?? "") ?? 0) }
        let volume = sample.reduce(0.0) { $0 + (Double($1.w ?? "") ?? 0) * (Double($1.r ?? "") ?? 0) }
        return VStack(spacing: 12) {
            LabeledContent("Total reps", value: String(reps))
            Divider()
            LabeledContent("Sample volume", value: volume.weightText + " lb")
        }.font(.headline.monospacedDigit()).trainingCard()
    }
}

private struct PracticeArt: View {
    let items: [Exercise]
    let active: Int?
    let split: Bool
    var preview = false
    private var targets: [String] {
        let visible = active.map { [items[$0]] } ?? items
        return visible.flatMap { item -> [String] in
            switch item.key {
            case "deadlift": ["hams"]
            case "incline": ["chest"]
            case "inclinecurl": ["biceps"]
            case "triceps": ["triceps"]
            case "pronefly": ["back", "shoulders"]
            default: []
            }
        }
    }

    var body: some View {
        let label = targets.map { $0 == "hams" ? "Hamstrings & glutes" : $0.capitalized }.joined(separator: " · ")
        VStack(spacing: 8) {
            ZStack {
                Canvas { context, size in
                    var axis = Path()
                    axis.move(to: CGPoint(x: 0, y: size.height / 2))
                    axis.addLine(to: CGPoint(x: size.width, y: size.height / 2))
                    axis.move(to: CGPoint(x: size.width / 2, y: 0))
                    axis.addLine(to: CGPoint(x: size.width / 2, y: size.height))
                    context.stroke(axis, with: .color(.white.opacity(0.16)), style: StrokeStyle(lineWidth: 1, dash: [3, 5]))
                }
                Image("muscle-body").renderingMode(.template).resizable().scaledToFit().foregroundStyle(Color(white: 0.4))
                ForEach(targets, id: \.self) { name in
                    Image("muscle-" + name).renderingMode(.template).resizable().scaledToFit().foregroundStyle(Color.lime)
                }
            }.frame(height: split ? 300 : preview ? 128 : 158).accessibilityHidden(true)
            Text(preview ? "Sample · " + label : label).font(.subheadline.bold()).foregroundStyle(Color.lime)
                .accessibilityLabel((preview ? "Sample target muscles, " : "Target muscles, ") + label)
        }.padding(12).background(Color.panel, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 20).strokeBorder(Color.rule))
    }
}

private struct NumberEntry: View {
    // A fold can replace the entire pane. The workout screen keeps uncommitted
    // numbers across layout changes without writing them into the saved set.
    let original: SetEntry
    @Binding var pending: SetEntry?
    private var entry: SetEntry { pending ?? original }
    let bodyweight: Bool
    let sample: Bool
    let button: String
    let commit: (SetEntry) -> Void
    @State private var error: String?
    @FocusState private var focused: Bool?
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 16)) : AnyLayout(HStackLayout(spacing: 8))
            layout {
                if !bodyweight { field(weight: true) }
                field(weight: false)
            }
            if let error { Text(error).foregroundStyle(.orange).font(.subheadline) }
            Button {
                focused = nil
                var weight = (entry.w ?? "").replacingOccurrences(of: ",", with: ".")
                if bodyweight { weight = "" }
                else if !weight.isEmpty || sample {
                    guard let number = Double(weight), (0...1000).contains(number),
                          (number * 2).rounded() == number * 2 else {
                        error = "Use 0 to 1,000 lb in half-pound steps."
                        return
                    }
                    weight = number.weightText
                }
                guard let reps = Int(entry.r ?? ""), (1...500).contains(reps) else {
                    error = "Enter a whole number from 1 to 500 for reps."
                    return
                }
                commit(SetEntry(w: weight, r: String(reps), done: true))
            } label: { Label(button, systemImage: "checkmark") }.buttonStyle(LimeButton())
        }
    }

    private func field(weight: Bool) -> some View {
        let label = weight ? "Weight · lb" : "Reps"
        let text = Binding<String>(get: { (weight ? entry.w : entry.r) ?? "" }, set: { value in
            // SwiftUI may write the same value a second time when the keypad closes.
            guard value != ((weight ? entry.w : entry.r) ?? "") else { return }
            error = nil
            var updated = entry
            if weight { updated.w = value } else { updated.r = value }
            pending = updated
        })
        return VStack(alignment: .leading, spacing: 8) {
            Text(label).kicker()
            HStack(spacing: 0) {
                adjust(-1, weight: weight, text: text)
                TextField("–", text: text).keyboardType(weight ? .decimalPad : .numberPad)
                    .focused($focused, equals: weight).multilineTextAlignment(.center)
                    .font(.title3.bold().monospacedDigit()).minimumScaleFactor(0.6)
                    .frame(minHeight: 52).accessibilityLabel(label)
                adjust(1, weight: weight, text: text)
            }.background(Color.panel, in: RoundedRectangle(cornerRadius: 14))
        }.frame(maxWidth: .infinity)
    }

    private func adjust(_ direction: Double, weight: Bool, text: Binding<String>) -> some View {
        Button {
            let current = Double(text.wrappedValue.replacingOccurrences(of: ",", with: ".")) ?? 0
            let next = current + direction * (weight ? 0.5 : 1)
            text.wrappedValue = min(weight ? 1000 : 500, max(weight ? 0 : 1, next)).weightText
        } label: {
            Image(systemName: direction < 0 ? "minus" : "plus").font(.body.bold()).frame(width: 44, height: 48)
        }.accessibilityLabel((direction < 0 ? "Decrease " : "Increase ") + (weight ? "weight in pounds" : "reps"))
    }
}

private struct Countdown: View {
    let deadline: Date
    let length: Int
    var extend: (() -> Void)?
    var dismiss: (() -> Void)?

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { clock in
            let left = max(0, Int(ceil(deadline.timeIntervalSince(clock.date))))
            let display = VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(left == 0 ? "Rest complete" : "Rest timer").kicker()
                    Spacer()
                    Text(String(format: "%d:%02d", left / 60, left % 60)).font(.title.bold().monospacedDigit())
                        .foregroundStyle(Color.lime).fixedSize()
                }
                ProgressView(value: min(Double(length), Double(left)), total: Double(max(1, length))).tint(.lime)
            }
            Group {
                if let extend, let dismiss {
                    let buttons = HStack(spacing: 16) {
                        Button(action: extend) {
                            Text("+15s").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                        }
                        Button(action: dismiss) {
                            Text(left == 0 ? "Done" : "Skip").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                        }
                    }.fixedSize()
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 16) { display; buttons }
                        VStack(spacing: 12) { display; buttons }
                    }
                } else { display }
            }.sensoryFeedback(.success, trigger: left == 0) { _, done in done }
        }
    }
}

private struct PhoneTraining: View {
    @ObservedObject var phone: PhoneStore
    let finished: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var selection: Exercise?
    @State private var index = 0
    @State private var discard = false
    @State private var review = false
    @State private var pendingEntry: SetEntry?
    private var editing: Bool { pendingEntry != nil }
    @State private var revision = 0

    private var draft: PhoneDraft? { phone.log?.draft }

    var body: some View {
        Group {
            if let draft {
                let current = selection ?? draft.currentInterval ?? draft.workout.blocks.lazy.compactMap { $0.pending(in: draft.live) }.first
                let pending = current.flatMap { draft.live.rows(for: $0).firstIndex { !$0.done } } ?? 0
                let selectedIndex = selection == nil ? pending : index
                TrainingPanes(spacing: 20) { _ in
                    VStack(alignment: .leading, spacing: 14) {
                        Text("\(draft.live.checked) of \(draft.workout.count) complete").kicker()
                        ProgressView(value: Double(draft.live.checked), total: Double(draft.workout.count)).tint(.lime)
                        if let current {
                            editor(current, at: selectedIndex, draft: draft)
                        } else {
                            Label("All sets complete", systemImage: "checkmark.circle.fill").font(.title2.bold()).foregroundStyle(Color.lime)
                        }
                        if editing {
                            Text("Save or discard these numbers before moving on.").font(.footnote).foregroundStyle(Color.muted)
                            Button("Discard edits", role: .destructive) {
                                pendingEntry = nil
                                revision += 1
                            }.frame(minHeight: 44)
                        } else {
                            Button("Finish workout") { review = true }
                                .buttonStyle(.bordered).controlSize(.large).disabled(draft.live.checked == 0)
                        }
                    }
                } secondary: { _ in
                    VStack(alignment: .leading, spacing: 16) {
                        Text("Tap any set to review or edit").kicker()
                        ForEach(draft.workout.blocks) { block in
                            VStack(alignment: .leading, spacing: 12) {
                                if block.isPair { Text("Superset · Rest after both moves").kicker() }
                                ForEach(block.items) { item in
                                    Text(item.displayName).font(.headline)
                                    ForEach(0..<item.rowCount, id: \.self) { i in
                                        let row = draft.live.rows(for: item)[i]
                                        Button {
                                            selection = item
                                            index = i
                                        } label: {
                                            HStack {
                                                Image(systemName: row.done ? "checkmark.circle.fill" : "circle")
                                                    .foregroundStyle(row.done ? Color.lime : .muted)
                                                Text(item.aero == true ? "Intervals" : "Set \(i + 1)").foregroundStyle(.white)
                                                Spacer()
                                                Text(item.aero == true ? item.prescription : row.done ? row.descriptionText : item.repRange + " reps")
                                                    .foregroundStyle(Color.muted)
                                            }.font(.subheadline).frame(minHeight: 44).contentShape(Rectangle())
                                        }
                                    }
                                }
                            }.trainingCard()
                        }
                        Button("Discard workout", role: .destructive) { discard = true }.frame(minHeight: 44)
                    }.disabled(editing)
                }
                .id("\(current?.id ?? "review")-\(selectedIndex)-\(draft.live.checked)")
                .scrollDismissesKeyboard(.interactively)
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    if let deadline = draft.restEnd {
                        Countdown(deadline: deadline, length: draft.restSeconds,
                                  extend: { phone.update { $0.draft?.extendRest() } },
                                  dismiss: { phone.update { $0.draft?.restEnd = nil } })
                            .padding(16).background(Color.panel)
                    }
                }
            }
        }
        .background(Color.ink)
        .navigationBarBackButtonHidden(editing)
        .navigationTitle("On this device").navigationBarTitleDisplayMode(.inline)
        .alert("Finish workout?", isPresented: $review) {
            Button("Save to History") {
                if phone.update({ try $0.finish() }) { finished() }
            }
            Button("Keep training", role: .cancel) {}
        } message: {
            let count = draft?.live.checked ?? 0
            Text("Only the \(count) logged \(count == 1 ? "entry" : "entries") will be saved on this device.")
        }
        .alert("Discard this workout?", isPresented: $discard) {
            Button("Discard", role: .destructive) {
                if phone.update({ $0.draft = nil }) { dismiss() }
            }
            Button("Keep training", role: .cancel) {}
        } message: { Text("All sets in this draft will be removed. Your saved history stays intact.") }
    }

    @ViewBuilder private func editor(_ item: Exercise, at i: Int, draft: PhoneDraft) -> some View {
        let row = draft.live.rows(for: item)[i]
        let last = phone.log?.history.lazy.compactMap { $0.movements.first { $0.id == item.id } }.first
        Text(item.displayName).introTitle()
        Text(item.aero == true ? item.prescription :
                "Set \(i + 1) of \(item.rowCount) · \(item.repRange) reps" + (item.perSide == true ? " per side" : ""))
            .foregroundStyle(Color.lime).font(.headline)
        if let last { Text("Last time · " + last.summary).font(.footnote).foregroundStyle(Color.muted) }
        if item.aero == true {
            if !row.done {
                intervals(item)
                Button("Log intervals") { record(SetEntry(done: true), item, i) }.buttonStyle(LimeButton())
            }
        } else {
            if let setup = item.setup { Text(setup).foregroundStyle(Color.muted) }
            NumberEntry(original: row, pending: $pendingEntry, bodyweight: draft.workout.isBodyweight, sample: false,
                        button: row.done ? "Save changes" : "Log set") { record($0, item, i) }
                .id(revision)
        }
        if row.done && !editing {
            Button("Undo entry", role: .destructive) { record(SetEntry(), item, i) }.frame(minHeight: 44)
        }
    }

    private func record(_ row: SetEntry, _ item: Exercise, _ i: Int) {
        guard phone.update({ try $0.draft?.record(row, for: item, at: i) }), let draft else { return }
        pendingEntry = nil
        let block = draft.workout.blocks.first { $0.items.contains { $0.id == item.id } }
        let partner = block?.partner(of: item, at: i, in: draft.live)
        let next = draft.workout.following(item, at: i, in: draft.live).next
        selection = next
        index = partner == nil ? (next.flatMap { draft.live.rows(for: $0).firstIndex { !$0.done } } ?? 0) : i
    }

    private func intervals(_ item: Exercise) -> some View {
        TimelineView(.periodic(from: .now, by: 1)) { tick in
            let timing = draft?.intervals?[item.id] ?? WorkoutTiming()
            let clock = timing.clock(for: item, now: tick.date)
            VStack(alignment: .leading, spacing: 8) {
                TrainingLine {
                    if clock.phase == .finished {
                        Text("Intervals complete")
                    } else {
                        Text("Round \(clock.round) · \(clock.phase.rawValue) \(clock.seconds)s")
                            .monospacedDigit()
                    }
                } trailing: {
                    HStack(spacing: 14) {
                        if let action = clock.action {
                            Button { phone.update { $0.draft?.toggleInterval(item) } } label: {
                                Text(action).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                            }
                        }
                        Button {
                            if phone.update({ $0.draft?.resetInterval(item) }) { selection = item }
                        } label: {
                            Text("Reset").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                        }
                    }
                }
                if let other = draft?.currentInterval, other.id != item.id,
                   let end = draft?.intervals?[other.id]?.intervalEnd, end > tick.date {
                    Text("Starting this timer pauses \(other.displayName).")
                        .font(.footnote).foregroundStyle(Color.muted)
                }
            }.trainingCard()
        }
    }
}

private struct PhoneHistory: View {
    @ObservedObject var phone: PhoneStore
    let justSaved: Bool
    @State private var deleting: PhoneSession?
    @State private var removed = false
    private var sessions: [PhoneSession] { phone.log?.history ?? [] }
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
                if justSaved && !removed {
                    Label("Saved on this device", systemImage: "checkmark.circle.fill")
                        .font(.title2.bold()).foregroundStyle(Color.lime)
                    if let log = phone.log, let next = Starter.plan(for: log.profile, kind: log.nextKind) {
                        Text("Up next · " + next.title + " · \(next.minutes) min").foregroundStyle(Color.muted)
                    }
                } else {
                    Label("Only on this device", systemImage: "lock.fill").kicker()
                }
                if sessions.isEmpty {
                    ContentUnavailableView("No workouts yet", systemImage: "dumbbell",
                                           description: Text("Finish a workout to see your sets here."))
                }
                ForEach(sessions) { session in
                    VStack(alignment: .leading, spacing: 12) {
                        HStack {
                            Text(session.date.formatted(date: .abbreviated, time: .shortened)).kicker()
                            Spacer()
                            Menu {
                                Button("Delete workout", role: .destructive) { deleting = session }
                            } label: {
                                Image(systemName: "ellipsis").frame(width: 44, height: 44)
                            }.accessibilityLabel("Workout options")
                        }
                        Text(session.title).font(.title2.bold())
                        Text(session.totals).foregroundStyle(Color.lime)
                        ForEach(session.movements) { item in
                            Divider()
                            Text(item.name).font(.headline)
                            Text(item.summary).foregroundStyle(Color.muted).monospacedDigit()
                        }
                    }.trainingCard()
                }
            }.frame(maxWidth: 560).padding().frame(maxWidth: .infinity)
        }.background(Color.ink).navigationTitle("History").navigationBarTitleDisplayMode(.inline)
            .alert("Delete this workout?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                   presenting: deleting) { session in
                Button("Delete", role: .destructive) {
                    if phone.update({ $0.history.removeAll { $0.id == session.id } }) { removed = true }
                }
                Button("Cancel", role: .cancel) {}
            } message: { session in
                Text("This permanently removes \(session.title) from the history on this device.")
            }
    }
}

private struct PairScreen: View {
    @EnvironmentObject private var store: TrainingStore
    @State private var code = ""
    @State private var name = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
    @State private var scanning = false
    @State private var inviteIssue: String?
    @FocusState private var focused: Bool

    var body: some View {
        TrainingPanes(spacing: 20) { _ in
            VStack(alignment: .leading, spacing: 16) {
                Label("One-time invite", systemImage: "lock.fill").kicker()
                Text("Pair this device").introTitle()
                Text("Scan the QR code or enter the eight digits. Codes work once for five minutes.")
                Text("TestFlight installs the app. Pairing uses a separate code from Lock In.")
                    .font(.subheadline).foregroundStyle(Color.muted)
                DisclosureGroup("Where do I get a code?") {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("**Your existing log**\nOn a paired device, open Setup → Paired devices → Get pairing code.")
                        Text("**Your first device**\nAsk the server owner for a code for your log. If you host Lock In, run `node --env-file=.env src/pairing.js` in the app folder on your server.")
                        Text("**Joining a friend’s server**\nAsk them to choose Invite someone else in Paired devices. Their device code would open their own history.")
                    }.font(.subheadline).padding(.top, 8)
                }
                if LocalLogScreen.hasLog {
                    Text("Your device-only log stays separate. Open it from Setup after pairing.").font(.subheadline).foregroundStyle(Color.lime)
                }
            }
        } secondary: { _ in
            VStack(alignment: .leading, spacing: 16) {
                Button {
                    focused = false
                    Task { await requestCamera() }
                } label: {
                    Label("Scan pairing QR code", systemImage: "qrcode.viewfinder")
                        .font(.headline).frame(maxWidth: .infinity, minHeight: 44)
                }.buttonStyle(.bordered)
                if let inviteIssue { Text(inviteIssue).font(.footnote).foregroundStyle(.orange) }
                VStack(alignment: .leading, spacing: 12) {
                    Text("Pairing code").kicker()
                    TextField("00000000", text: $code)
                        .keyboardType(.numberPad).textContentType(.oneTimeCode).focused($focused)
                        .autocorrectionDisabled().font(.title.bold().monospacedDigit()).tracking(5)
                        .multilineTextAlignment(.center).padding(.vertical, 16)
                        .background(Color.ink, in: RoundedRectangle(cornerRadius: 12))
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(focused ? Color.lime : .rule))
                        .accessibilityLabel("Eight-digit pairing code").privacySensitive()
                        .onChange(of: code) { _, value in
                            let digits = PairInvite.typedDigits(value)
                            guard !value.isEmpty else { return }
                            guard !digits.isEmpty else {
                                code = ""
                                inviteIssue = "Enter eight digits. Spaces and dashes are OK."
                                return
                            }
                            inviteIssue = nil
                            // Rewriting a partial entry can drop the next keystroke.
                            // Only format a complete code and reveal Pair device on iPad.
                            if digits.count == 8 {
                                if value != digits { code = digits }
                                focused = false
                            }
                        }
                    Text("Device name").kicker()
                    TextField("Device name", text: $name).padding(14)
                        .background(Color.ink, in: RoundedRectangle(cornerRadius: 12))
                        .onChange(of: name) { _, value in name = String(value.prefix(50)) }
                    Text("Use your own code or a personal invite. This device can see and edit the paired log.")
                        .font(.footnote).foregroundStyle(Color.muted)
                    Button {
                        guard let digits = PairInvite.completeDigits(code) else { return }
                        focused = false
                        Task {
                            await store.pair(code: digits, name: name.trimmingCharacters(in: .whitespacesAndNewlines))
                            code = ""
                        }
                    } label: {
                        if store.busy { ProgressView().tint(.ink) }
                        else { Label("Pair device", systemImage: "link") }
                    }.buttonStyle(LimeButton()).disabled(PairInvite.completeDigits(code) == nil || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }.trainingCard()
                DisclosureGroup("Lost access or code expired?") {
                    Text("Request a fresh code from a paired device. If you lost your last device, ask the server owner for a new code for the same profile. In Setup, disconnect any lost devices.")
                        .font(.subheadline).foregroundStyle(Color.muted).padding(.top, 8)
                }
            }.disabled(store.busy)
        }
        .navigationBarTitleDisplayMode(.inline).navigationBarBackButtonHidden(store.busy)
        .scrollDismissesKeyboard(.interactively).background(Color.ink)
        .sheet(isPresented: $scanning) {
            NavigationStack {
                InviteScanner { value in
                    scanning = false
                    guard let value else {
                        inviteIssue = "Camera unavailable. Enter your code below."
                        return
                    }
                    // Cancel keeps a typed code. A completed scan replaces it,
                    // including when the new invitation cannot be used.
                    code = PairInvite.code(in: value) ?? ""
                    if code.isEmpty {
                        inviteIssue = "That QR code isn’t a Lock In invite. Check the invite or enter the eight digits."
                    }
                }
                .navigationTitle("Scan a Lock In invite").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { scanning = false } } }
            }
        }
    }

    private func requestCamera() async {
        guard DataScannerViewController.isSupported else {
            inviteIssue = "Scanning isn’t supported on this device. Enter the eight digits below."
            return
        }
        guard await AVCaptureDevice.requestAccess(for: .video), DataScannerViewController.isAvailable else {
            inviteIssue = "Enter the code below or enable Camera for Lock In in Settings."
            return
        }
        inviteIssue = nil
        scanning = true
    }
}

private struct InviteScanner: UIViewControllerRepresentable {
    let completion: (String?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(completion) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])],
                                                isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        Task { @MainActor [weak scanner] in
            do { try scanner?.startScanning() }
            catch { completion(nil) }
        }
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {}
    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.delegate = nil
        scanner.stopScanning()
    }

    @MainActor final class Coordinator: DataScannerViewControllerDelegate {
        private let completion: (String?) -> Void
        init(_ completion: @escaping (String?) -> Void) { self.completion = completion }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            guard case let .barcode(code) = items.first else { return }
            scanner.delegate = nil
            scanner.stopScanning()
            completion(code.payloadStringValue)
        }

        func dataScanner(_ scanner: DataScannerViewController,
                         becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
            completion(nil)
        }
    }
}
#endif

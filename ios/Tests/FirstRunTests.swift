import Foundation

// xcrun --sdk macosx swiftc ios/LockIn/{Models,FirstRun}.swift ios/Tests/FirstRunTests.swift -o /tmp/first-run
// /tmp/first-run public/Starters.json
@main private struct FirstRunTests {
    @MainActor static func main() throws {
        let invite = "https://lockin.roflix.club/#pair="
        precondition(PairInvite.code(in: invite + "00001234") == "00001234")
        for wrong in [
            "http://lockin.roflix.club/#pair=12345678", "https://lockin.roflix.club.example/#pair=12345678",
            "https://lockin.roflix.club@other.example/#pair=12345678", "https://lockin.roflix.club/?pair=12345678",
            invite + "1234567", invite + "123456789", invite + "1234567a", invite + "12345678&another=1",
            invite + "１２３４５６７８", invite + "12345678\n", "12345678", "https://other.example"
        ] {
            precondition(PairInvite.code(in: wrong) == nil)
        }

        let url = URL(fileURLWithPath: CommandLine.arguments[1])
        let plans = try Starter.load(from: url)
        for minutes in [20, 45, 60] {
            let normal = PhoneProfile(experience: .regular, minutes: minutes)
            let sample = Starter.plan(for: normal, in: plans)!
            let pair = sample.blocks.first(where: \.isPair)!
            precondition(pair.items.count == 2 && pair.items[1].rest == (minutes == 20 ? 90 : 45))
            precondition(sample.exercises.count == (minutes == 20 ? 3 : minutes == 45 ? 7 : 9))
            for gear in PhoneProfile.Gear.allCases {
                for experience in PhoneProfile.Experience.allCases {
                    for goal in PhoneProfile.Goal.allCases {
                        let profile = PhoneProfile(goal: goal, experience: experience, minutes: minutes, equipment: gear)
                        let plan = Starter.plan(for: profile, in: plans)!
                        precondition(plan.equipment == gear.rawValue && plan.minutes == minutes)
                        precondition(plan.effort == (goal == .consistency || experience == .new ? "easy" : "normal"))
                        precondition(plan.kind == (goal == .conditioning && gear != .bodyweight ? "AERO" : "LIFT"))
                        precondition(plan.count > 0 && plan.exercises.allSatisfy { $0.last == nil })
                        if gear == .bodyweight { precondition(plan.isBodyweight) }
                        if gear == .noBench { precondition(plan.exercises.allSatisfy { $0.bench == nil }) }
                    }
                }
            }
        }

        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appending(path: "Training.json")
        let store = PhoneStore(url: file)
        precondition(!store.unreadable && store.log == nil)
        let profile = PhoneProfile(goal: .strength, experience: .regular)
        let lift = Starter.plan(for: profile, in: plans)!
        let pair = lift.blocks.first(where: \.isPair)!.items
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        precondition(store.save(PhoneLog(profile: profile, draft: PhoneDraft(workout: lift))))
        precondition(!store.update { try $0.finish() })
        precondition(store.log!.history.isEmpty && store.log!.draft != nil)
        for row in [SetEntry(w: "-2", r: "5", done: true), SetEntry(w: "1", r: "0", done: true)] {
            precondition(!store.update { try $0.draft?.record(row, for: pair[0], at: 0) })
            precondition(store.log!.draft!.live.checked == 0)
        }
        let row = SetEntry(w: "31.5", r: "7", done: true)
        precondition(store.update { try $0.draft?.record(row, for: pair[0], at: 0, now: now) })
        precondition(store.log!.draft!.restEnd == nil)
        let resumed = PhoneStore(url: file)
        precondition(resumed.log!.history.isEmpty && resumed.log!.draft!.live.checked == 1)
        precondition(resumed.update { try $0.draft?.record(row, for: pair[1], at: 0, now: now) })
        let deadline = now.addingTimeInterval(90)
        precondition(PhoneStore(url: file).log?.draft?.restEnd == deadline)
        let edited = SetEntry(w: "12.5", r: "9", done: true)
        precondition(resumed.update { try $0.draft?.record(edited, for: pair[0], at: 0) })
        precondition(resumed.log!.draft!.restEnd == deadline)
        precondition(resumed.update { try $0.finish() })
        precondition(!resumed.update { try $0.finish() })
        let reopened = PhoneStore(url: file)
        precondition(reopened.log!.profile.experience == .regular && reopened.log!.draft == nil)
        precondition(reopened.log!.history.count == 1 && reopened.log!.history[0].count == 2)
        precondition(reopened.log!.history[0].movements.map(\.entries) == [[edited], [row]])

        for plan in plans {
            var draft = PhoneDraft(workout: plan)
            for exercise in plan.exercises {
                for index in 0..<exercise.rowCount {
                    let reps = SetEntry(w: plan.isBodyweight ? "" : "20", r: "6", done: true)
                    try draft.record(exercise.aero == true ? SetEntry(done: true) : reps, for: exercise, at: index)
                }
            }
            let session = try PhoneSession(draft)
            precondition(session.count == plan.count && draft.restEnd == nil)
            precondition(session.movements.allSatisfy { !$0.summary.isEmpty })
            if plan.isBodyweight { precondition(session.movements.allSatisfy { !$0.summary.contains("lb") }) }
        }

        let damaged = Data("damaged".utf8)
        try damaged.write(to: file)
        let locked = PhoneStore(url: file)
        precondition(locked.unreadable && !locked.save(PhoneLog(profile: profile)))
        let stillDamaged = try Data(contentsOf: file)
        precondition(stillDamaged == damaged)
        print("Passed invite validation, \(plans.count) plans, private preferences, draft recovery, rest timing, saved history and unreadable-log protection.")
    }
}

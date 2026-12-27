import Foundation

// xcrun --sdk macosx swiftc ios/LockIn/{Models,FirstRun}.swift ios/Tests/FirstRunTests.swift -o /tmp/first-run
// /tmp/first-run public/Starters.json
@main private struct FirstRunTests {
    @MainActor static func main() throws {
        let host = "lockin.roflix.club"
        let invite = "https://\(host)/#pair="
        precondition(PairInvite.link(for: "00001234", host: host) == invite + "00001234")
        precondition(PairInvite.code(in: invite + "00001234", host: host) == "00001234")
        for server in ["gym.example.org", "gym.example.org:8843", "GYM.example.org:443"] {
            let link = PairInvite.link(for: "00001234", host: server)
            let port = server.hasSuffix(":8843") ? ":8843" : ""
            precondition(link == "https://gym.example.org\(port)/#pair=00001234")
            precondition(PairInvite.code(in: link!, host: server) == "00001234")
            precondition(PairInvite.code(in: link!, host: host) == nil)
            precondition(PairInvite.code(in: invite + "00001234", host: server) == nil)
        }
        precondition(PairInvite.code(in: invite + "00001234", host: nil) == nil)
        precondition(PairInvite.link(for: "00001234", host: "") == nil)
        precondition(PairInvite.link(for: "1 23-456", host: host) == nil)
        precondition(PairInvite.typedDigits("00-01") == "0001")
        precondition(PairInvite.typedDigits(" 0000-1234 ") == "00001234")
        precondition(PairInvite.completeDigits("0123-456") == nil)
        precondition(PairInvite.completeDigits("01 23-45 67") == "01234567")
        precondition(PairInvite.completeDigits("12345" + "9 87") == "12345987")
        for invalid in ["123456789", "１２３４５６７８", "1234567x", invite + "00001234"] {
            precondition(PairInvite.typedDigits(invalid).isEmpty)
            precondition(PairInvite.completeDigits(invalid) == nil)
        }
        for wrong in [
            "http://lockin.roflix.club/#pair=12345678", "https://lockin.roflix.club.example/#pair=12345678",
            "https://lockin.roflix.club@other.example/#pair=12345678", "https://lockin.roflix.club/?pair=12345678",
            invite + "1234567", invite + "123456789", invite + "1234567a", invite + "12345678&another=1",
            invite + "１２３４５６７８", invite + "12345678\n", "12345678", "https://other.example"
        ] {
            precondition(PairInvite.code(in: wrong, host: host) == nil)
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
        var timer = resumed.log!.draft!
        timer.extendRest(now: now + 10)
        timer.extendRest(now: now + 11)
        precondition(timer.restEnd == deadline + 30 && timer.restSeconds == 120)
        timer.extendRest(now: deadline + 30)
        precondition(timer.restEnd == deadline + 45 && timer.restSeconds == 15)
        timer.extendRest(now: deadline + 60)
        precondition(timer.restEnd == deadline + 75 && timer.restSeconds == 15)
        timer.restEnd = nil
        timer.extendRest(now: deadline + 90)
        precondition(timer.restEnd == nil && timer.live.checked == 2)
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

        // Leave, relaunch, pause and resume one Aero interval. A second
        // interval, even one with the same exercise key, has its own clock.
        let longAero = plans.first { $0.kind == "AERO" && $0.minutes == 60 }!
        let intervals = longAero.exercises.filter { $0.aero == true }
        let move = intervals.first!
        let other = intervals.first { $0.id != move.id && $0.key == move.key }!
        var current = PhoneDraft(workout: longAero)
        let ready = WorkoutTiming().clock(for: move, now: now)
        precondition(ready.phase == .ready && ready.action == "Start" && ready.seconds == move.work)
        current.toggleInterval(move, now: now)
        let running = current.intervals![move.id]!
        precondition(running.clock(for: move, now: now).phase == .work)
        let rest = running.clock(for: move, now: now.addingTimeInterval(Double(move.work!)))
        precondition(rest.phase == .rest && rest.seconds == move.rest && rest.action == "Pause")
        precondition(running.clock(for: other, now: now).phase == .ready)
        let intervalEnd = current.intervals![move.id]!.intervalEnd!
        precondition(running.clock(for: move, now: intervalEnd).phase == .finished)
        precondition(reopened.update { $0.draft = current })
        let again = PhoneStore(url: file)
        precondition(again.log!.draft!.intervals![move.id]!.intervalEnd == intervalEnd)
        precondition(again.update { $0.draft!.toggleInterval(move, now: now.addingTimeInterval(5)) })
        let paused = PhoneStore(url: file)
        precondition(paused.log!.draft!.intervals![move.id]!.pausedSeconds == intervalEnd.timeIntervalSince(now) - 5)
        let frozen = paused.log!.draft!.intervals![move.id]!.clock(for: move, now: now.addingTimeInterval(27))
        precondition(frozen.phase == .paused && frozen.action == "Resume" && frozen.seconds == move.work! - 5)
        precondition(paused.update { $0.draft!.toggleInterval(other, now: now.addingTimeInterval(30)) })
        precondition(PhoneStore(url: file).log?.draft?.currentInterval?.id == other.id)
        let otherEnd = paused.log!.draft!.intervals![other.id]!.intervalEnd!
        precondition(paused.update { $0.draft!.toggleInterval(move, now: now.addingTimeInterval(45)) })
        precondition(paused.log!.draft!.intervals![move.id]!.intervalEnd == intervalEnd.addingTimeInterval(40))
        let resumedDraft = PhoneStore(url: file).log!.draft!
        precondition(resumedDraft.currentInterval?.id == move.id)
        precondition(resumedDraft.intervals!.values.filter { $0.intervalEnd != nil }.count == 1)
        precondition(resumedDraft.intervals![other.id]?.pausedSeconds == otherEnd.timeIntervalSince(now) - 45)
        precondition(paused.update { try $0.draft!.record(SetEntry(done: true), for: move, at: 0) })
        precondition(paused.log!.draft!.currentInterval == nil)
        precondition(paused.log!.draft!.intervals![move.id] == nil && paused.log!.draft!.intervals![other.id] != nil)

        // Logging a core set during an interval can only start the rest clock.
        var circuit = PhoneDraft(workout: longAero)
        circuit.toggleInterval(move, now: now)
        let core = longAero.exercises.first { $0.aero != true }!
        try circuit.record(SetEntry(r: "8", done: true), for: core, at: 0, now: now + 4)
        let interrupted = circuit.intervals![move.id]!.clock(for: move, now: now + 30)
        precondition(interrupted.phase == .paused && interrupted.seconds == move.work! - 4)
        precondition(circuit.restEnd == now + 4 + Double(core.rest))
        circuit.toggleInterval(move, now: now + 30)
        precondition(circuit.restEnd == nil)
        precondition(circuit.intervals![move.id]!.clock(for: move, now: now + 31).seconds == move.work! - 5)

        let damaged = Data("damaged".utf8)
        try damaged.write(to: file)
        let locked = PhoneStore(url: file)
        precondition(locked.unreadable && !locked.save(PhoneLog(profile: profile)))
        let stillDamaged = try Data(contentsOf: file)
        precondition(stillDamaged == damaged)
        print("Passed invite validation, \(plans.count) plans, private preferences, draft recovery, rest timing, saved history and unreadable-log protection.")
    }
}

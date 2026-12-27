import Foundation
#if os(iOS)
import WidgetKit
#endif

// The widget only receives this daily summary. No account, credential, server
// address, private move name, or detailed health history crosses the boundary.
struct WidgetSnapshot: Codable, Equatable, Sendable {
    static let widgetKind = "club.roflix.lockin.today"
    static let refreshInterval: TimeInterval = 30 * 60
    var updated: Date
    let recovery: String?
    let readiness: Int?
    let kind: String
    let minutes: Int
    let title: String
    let weekDone: Int
    let doneToday: Bool
    let weekStart: String?
    let activeDays: [String]
    let today: String?
    let onTonal: Bool?

    init(updated: Date, recovery: String?, readiness: Int?, kind: String,
         minutes: Int, title: String, weekDone: Int, doneToday: Bool,
         weekStart: String? = nil, activeDays: [String] = [], today: String? = nil,
         onTonal: Bool = false) {
        self.updated = updated
        self.recovery = recovery
        self.readiness = readiness.flatMap { (0...100).contains($0) ? $0 : nil }
        self.kind = kind
        self.minutes = minutes
        self.title = title
        self.weekDone = weekDone
        self.doneToday = doneToday
        self.weekStart = weekStart
        self.activeDays = activeDays
        self.today = today
        self.onTonal = onTonal
    }

    // Remove yesterday's plan even if the app stays closed overnight.
    var expires: Date {
        let limit = updated.addingTimeInterval(24 * 3600)
        return min(limit, Calendar.current.dateInterval(of: .day, for: updated)?.end ?? limit)
    }

    // A Home Screen resize can restore an earlier timeline for that size.
    // Recheck the local file even if the app stays closed until tomorrow.
    func nextRefresh(after date: Date) -> Date {
        min(expires, date.addingTimeInterval(Self.refreshInterval))
    }

    func current(at date: Date) -> Bool {
        updated <= date.addingTimeInterval(60) && date < expires
    }

    static func save(_ snapshot: Self) {
        #if os(iOS)
        guard let url = fileURL else { return }
        if var previous = read(), previous.current(at: snapshot.updated),
           snapshot.updated.timeIntervalSince(previous.updated) < refreshInterval {
            // Polls with unchanged data should not consume the widget refresh budget.
            previous.updated = snapshot.updated
            if previous == snapshot { return }
        }
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(),
                                                    withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(snapshot)
            try data.write(to: url, options: [.atomic, .completeFileProtection])
            reload()
        } catch {
            // The shared container can be protected while the phone is locked.
            // Keep the app working and retry on its next successful refresh.
        }
        #endif
    }

    static func clear() {
        #if os(iOS)
        if let url = fileURL { try? FileManager.default.removeItem(at: url) }
        reload()
        #endif
    }

    #if os(iOS)
    static func reload() {
        WidgetCenter.shared.reloadTimelines(ofKind: widgetKind)
    }
    #endif

    static func read() -> Self? {
        #if os(iOS)
        guard let url = fileURL, let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(Self.self, from: data)
        #else
        return nil
        #endif
    }

    #if os(iOS)
    private static var fileURL: URL? {
        // Caches are excluded from device backups. If sharing is unavailable,
        // remain unconfigured rather than caching a second copy in app defaults.
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.club.roflix.lockin")?
            .appending(path: "Library/Caches/Today-v1.json")
    }
    #endif
}

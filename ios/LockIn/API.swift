import Combine
import CryptoKit
import Foundation
import Security

struct LockAPIError: LocalizedError {
    let status: Int
    let message: String
    // True only if every route failed its health check before a write.
    var requestNotSent = false
    var errorDescription: String? { message }
}

private func setting(_ key: String) -> String {
    Bundle.main.object(forInfoDictionaryKey: key) as? String ?? ""
}

private enum Origin {
    static let wan = URL(string: "https://" + setting("WANHost") + "/")
    static let lan: URL? = {
        guard !setting("LANHost").isEmpty, setting("LANPin").count == 64,
              let port = UInt16(setting("LANPort")), port > 0 else { return nil }
        return URL(string: "https://" + setting("LANHost") + ":" + String(port) + "/")
    }()

    // Only the path and query may come from the caller. Never attach lk to a supplied URL.
    static func endpoint(_ path: String, on origin: URL) throws -> URL {
        let relative = path.hasPrefix("/") ? String(path.dropFirst()) : path
        let api = relative.hasPrefix("api/") ? relative : "api/" + relative
        guard let parts = URLComponents(string: path), parts.scheme == nil, parts.host == nil,
              parts.fragment == nil, !path.hasPrefix("//"), !parts.path.contains("\\"),
              !parts.path.split(separator: "/").contains(where: { $0 == ".." || $0 == "." }),
              let url = URL(string: api, relativeTo: origin)?.absoluteURL,
              url.scheme == "https", url.host != nil, url.host == origin.host, url.port == origin.port,
              url.user == nil, url.password == nil, url.path.hasPrefix("/api/") else {
            throw LockAPIError(status: 400, message: "Invalid Lock In request.")
        }
        return url
    }

    static func respond(_ challenge: URLAuthenticationChallenge,
                        _ reply: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard space.host == lan?.host else { reply(.performDefaultHandling, nil); return }
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              space.port == lan?.port,
              let trust = space.serverTrust,
              let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
              SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map({ String(format: "%02x", $0) }).joined() == setting("LANPin").lowercased()
        else { reply(.cancelAuthenticationChallenge, nil); return }
        reply(.useCredential, URLCredential(trust: trust))
    }
}

// Probes and API calls share the same TLS rules. Cookies are handled explicitly below.
private final class Probe: NSObject, URLSessionTaskDelegate {
    static func makeSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = 90
        return URLSession(configuration: config, delegate: Probe(), delegateQueue: nil)
    }

    static func healthy(_ origin: URL, using session: URLSession) async -> Bool {
        let request = URLRequest(url: origin.appendingPathComponent("health"),
                                 cachePolicy: .reloadIgnoringLocalCacheData,
                                 timeoutInterval: origin == Origin.lan ? 2 : 5)
        guard let (data, result) = try? await session.data(for: request),
              (result as? HTTPURLResponse)?.statusCode == 200 else { return false }
        return (try? JSONDecoder().decode([String:String].self, from: data))?["app"] == "lockin"
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        Origin.respond(challenge, completionHandler)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

private struct Pairing: Codable {
    let token: String
    let expires: Date
    let draftScope: UUID?
    var valid: Bool {
        expires > Date() && token.utf8.count == 64 &&
        token.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    init(_ response: HTTPURLResponse, login: Data) throws {
        struct Login: Decodable { let draftScope: String? }
        let log = try JSONDecoder().decode(Login.self, from: login)
        draftScope = log.draftScope.flatMap(UUID.init(uuidString:))
        guard let url = response.url, let header = response.value(forHTTPHeaderField: "Set-Cookie"),
              let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: url)
                .first(where: { $0.name == "lk" && $0.domain == url.host && $0.path == "/" }),
              cookie.isSecure, cookie.isHTTPOnly, let expiration = cookie.expiresDate else {
            throw LockAPIError(status: response.statusCode, message: "Lock In did not return a secure pairing.")
        }
        token = cookie.value
        expires = expiration
        guard valid else { throw LockAPIError(status: 401, message: "Invalid pairing. Get a new code.") }
    }

    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "club.roflix.lockin") + ".pairing",
         kSecAttrAccount as String: "lk@" + setting("WANHost")]
    }

    static func read() -> Pairing? {
        var request = query
        request[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data, let pairing = try? JSONDecoder().decode(Self.self, from: data),
              pairing.valid else { return nil }
        return pairing
    }

    func save() throws {
        let values: [String: Any] = [kSecValueData as String: try JSONEncoder().encode(self),
                                     kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        var status = SecItemUpdate(Self.query as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(Self.query.merging(values) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else {
            throw LockAPIError(status: 0, message: "Couldn’t save this pairing in Keychain. Unlock this device and use a new code.")
        }
    }

    static func remove() { SecItemDelete(query as CFDictionary) }
}

@MainActor final class LockAPI: ObservableObject {
    @Published private(set) var route = "Connecting"
    @Published private var pairing = Pairing.read()
    var draftScope: UUID? { pairing?.draftScope }
    var isPaired: Bool { pairing?.valid == true }

    private let session = Probe.makeSession()
    private var retryLAN = Date.distantPast
    private var generation = 0
    private struct Failure: Decodable { let error: String }

    deinit { session.invalidateAndCancel() }

    func retryKeychain() -> Bool {
        if pairing == nil { pairing = Pairing.read() }
        return isPaired
    }

    func preferLAN() { retryLAN = .distantPast }

    func pair(code: String, name: String) async throws {
        let body = try JSONEncoder().encode(["code": code, "name": name])
        let (data, response) = try await request("login", body: body, login: true)
        let credential = try Pairing(response, login: data)
        try credential.save()
        generation += 1
        pairing = credential
    }

    func clearSession() {
        generation += 1
        pairing = nil
        Pairing.remove()
    }

    func get<T: Decodable>(_ path: String) async throws -> T {
        let (data, _) = try await request(path)
        return try JSONDecoder().decode(T.self, from: data)
    }

    func post<T: Decodable, B: Encodable>(_ path: String, _ body: B) async throws -> T {
        let (data, _) = try await request(path, body: JSONEncoder().encode(body))
        return try JSONDecoder().decode(T.self, from: data)
    }

    private func failed(_ origin: URL) {
        if origin == Origin.lan { retryLAN = Date().addingTimeInterval(45) }
    }

    private func request(_ path: String, body: Data? = nil, login: Bool = false) async throws -> (Data, HTTPURLResponse) {
        guard login || isPaired else { throw LockAPIError(status: 401, message: "Pair this device to continue.") }
        let current = generation
        let order = Date() >= retryLAN ? [Origin.lan, Origin.wan] : [Origin.wan, Origin.lan]
        var failure = LockAPIError(status: 0, message: "Can’t reach Lock In. Check your connection and try again.")
        for origin in order.compactMap({ $0 }) {
            try Task.checkCancellation()
            let url = try Origin.endpoint(path, on: origin)
            let label = origin == Origin.lan ? "Home Wi-Fi" : "Remote"
            // Fail over before sending a write. A lost reply does not tell us whether it committed.
            if body != nil || (origin == Origin.lan && route != label) {
                let healthy = await Probe.healthy(origin, using: session)
                try Task.checkCancellation()
                guard current == generation else { throw CancellationError() }
                guard healthy else { failed(origin); continue }
            }
            var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData,
                                     timeoutInterval: body == nil ? 15 : 60)
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            if !login, let pairing {
                request.setValue("lk=" + pairing.token, forHTTPHeaderField: "Cookie")
            }
            if let body {
                request.httpMethod = "POST"
                request.httpBody = body
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }

            let result: (Data, URLResponse)
            do {
                result = try await session.data(for: request)
            } catch {
                try Task.checkCancellation()
                guard current == generation else { throw CancellationError() }
                failed(origin)
                if body == nil { continue }
                route = "Offline"
                throw LockAPIError(status: 0, message: login
                    ? "Pairing was interrupted. Get a new code and try again."
                    : "Connection lost. Refresh to check whether the change was saved before trying again.")
            }
            try Task.checkCancellation()
            guard current == generation else { throw CancellationError() }
            let (data, response) = result
            guard let http = response as? HTTPURLResponse else { throw failure }
            let status = http.statusCode
            let reason = (try? JSONDecoder().decode(Failure.self, from: data))?.error
            if reason == nil && (502...599).contains(status) {
                failed(origin)
                failure = LockAPIError(status: status, message: "Lock In is temporarily unavailable.")
                if body == nil { continue }
                route = "Offline"
                throw failure
            }
            if route != label { route = label }
            if origin == Origin.lan { preferLAN() }
            guard (200...299).contains(status) else {
                throw LockAPIError(status: status, message: reason ?? "Lock In returned an error (\(status)).")
            }
            return (data, http)
        }
        route = "Offline"
        failure.requestNotSent = body != nil
        throw failure
    }
}

import Foundation
import Security

/** Small values kept on this phone. */
enum Local {
    static func load<T: Decodable>(_ key: String, _ fallback: T) -> T {
        guard let data = UserDefaults.standard.data(forKey: "bro.\(key)") else { return fallback }
        return (try? JSONDecoder().decode(T.self, from: data)) ?? fallback
    }

    static func save<T: Encodable>(_ key: String, _ value: T?) {
        guard let value, let data = try? JSONEncoder().encode(value) else {
            return UserDefaults.standard.removeObject(forKey: "bro.\(key)")
        }
        UserDefaults.standard.set(data, forKey: "bro.\(key)")
    }
}

/** Where the app connects, and who as. */
enum Session {
    private static var cached: String?
    private static var loaded = false

    static var server: String {
        #if DEBUG
        if let test = ProcessInfo.processInfo.environment["BRO_SERVER"] { return test }
        #endif
        let saved = Local.load("server", "")
        return saved.isEmpty ? builtIn : saved
    }

    /** Set when the app is built. Empty if nobody told the build. */
    static var builtIn: String {
        let value = Bundle.main.object(forInfoDictionaryKey: "BroServer") as? String ?? ""
        return value.hasPrefix("http") ? value : ""
    }

    static func setServer(_ address: String) throws {
        let trimmed = address.trimmingCharacters(in: .whitespacesAndNewlines)
        let full = trimmed.hasPrefix("http://") || trimmed.hasPrefix("https://") ? trimmed : "https://\(trimmed)"
        guard let parts = URLComponents(string: full), let scheme = parts.scheme, let host = parts.host, host.contains(".") else {
            throw ApiError(status: 0, message: "That doesn't look like a web address")
        }
        Local.save("server", "\(scheme)://\(host)\(parts.port.map { ":\($0)" } ?? "")")
    }

    static var token: String? {
        get {
            #if DEBUG
            if let test = ProcessInfo.processInfo.environment["BRO_TOKEN"] { return test }
            #endif
            if !loaded {
                cached = Keychain.read() ?? Local.load("token", String?.none)
                loaded = true
            }
            return cached
        }
        set {
            cached = newValue
            loaded = true
            // Sideloaded copies can't always use the keychain, so fall back.
            let kept = Keychain.write(newValue)
            Local.save("token", kept ? nil : newValue)
        }
    }
}

private enum Keychain {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "app.bro.client",
        kSecAttrAccount as String: "token",
    ]

    static func read() -> String? {
        var q = query
        q[kSecReturnData as String] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func write(_ value: String?) -> Bool {
        SecItemDelete(query as CFDictionary)
        guard let value else { return true }
        var q = query
        q[kSecValueData as String] = Data(value.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }
}

struct Prefs: Codable, Equatable {
    var theme = "system"
    var sounds = true
    /** Play sounds even with the ring switch on silent. */
    var soundsWhenSilent = true
    var notifications = true
    var noiseSuppression = true
    var echoCancellation = true
    /** Per person playback volume, 0 to 1. */
    var volumes: [String: Double] = [:]
}

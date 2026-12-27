import Foundation
import UserNotifications

/**
 Notifications shown by the app itself, which works while it's running. Push
 while it's closed needs a paid Apple developer account.
 */
@MainActor
enum Alerts {
    static func ask() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    }

    /** Nothing can be shown until you've agreed, so this asks the first time you're in. */
    static func askOnce() {
        guard Store.shared.active, !Local.load("askedNotifications", false) else { return }
        Local.save("askedNotifications", true)
        Task { _ = await ask() }
    }

    static func show(title: String, body: String, channelId: String) {
        guard Store.shared.prefs.notifications else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.threadIdentifier = channelId
        if Sounds.shared.leftToNotifications && Store.shared.prefs.sounds { content.sound = .default }
        content.userInfo = ["channelId": channelId]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }

    static let call = "call", answer = "answer", decline = "decline"

    /** Puts Answer and Decline on notifications about calls. */
    static func setUp() {
        UNUserNotificationCenter.current().setNotificationCategories([
            UNNotificationCategory(identifier: call, actions: [
                UNNotificationAction(identifier: answer, title: "Answer", options: [.foreground]),
                UNNotificationAction(identifier: decline, title: "Decline", options: [.destructive]),
            ], intentIdentifiers: []),
        ])
    }

    /** Shown whether or not the app is open. */
    static func ring(from: String, channelId: String) {
        guard Store.shared.prefs.notifications else { return }
        let content = UNMutableNotificationContent()
        content.title = from
        content.body = "Is calling you"
        content.categoryIdentifier = call
        content.userInfo = ["channelId": channelId]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: call, content: content, trigger: nil))
    }

    static func stopRing() {
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [call])
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [call])
    }

    static func incoming(_ m: Message) {
        let store = Store.shared
        guard let me = store.me, let ch = store.channel(m.channelId), !store.isWatching(m.channelId) else { return }
        guard m.system == nil, m.authorId != me.id || m.webhook != nil, store.myStatus != .dnd else { return }
        let forMe = ch.type == .dm || m.mentions.contains(me.id)
        if forMe, !Sounds.shared.leftToNotifications { Sounds.shared.play(.message) }
        let from = m.webhook?.name ?? store.name(m.authorId)
        let text = Markdown.plain(m.content)
        let body = text.isEmpty ? (m.attachments.isEmpty ? "Sent a message" : "Sent a file") : String(text.prefix(180))
        let title = ch.type == .dm ? from : "\(from) in #\(ch.name)"
        if store.active {
            // Anything new gets a banner while you're here. Only messages for you make a sound.
            store.announce(Banner(message: m, title: title, text: body))
        } else if forMe {
            show(title: title, body: body, channelId: ch.id)
        }
    }

    static func friend(_ userId: String, _ what: String) {
        let store = Store.shared
        guard store.myStatus != .dnd else { return }
        if !Sounds.shared.leftToNotifications { Sounds.shared.play(.message) }
        if store.active {
            store.say("\(store.name(userId)) \(what.prefix(1).lowercased())\(what.dropFirst())")
        } else {
            show(title: store.name(userId), body: what, channelId: "")
        }
    }
}

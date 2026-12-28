import SwiftUI
import UserNotifications

@main
struct BroApp: App {
    @UIApplicationDelegateAdaptor(Delegate.self) private var delegate
    @Environment(\.scenePhase) private var phase
    private let store = Store.shared

    var body: some Scene {
        WindowGroup {
            Root()
                .font(.bro(.body))
                .tint(.accentText)
                .preferredColorScheme(ColorScheme(Look.style(store.prefs.theme)))
        }
        .onChange(of: phase, initial: true) { _, now in
            Socket.shared.appChanged(active: now == .active)
            if now == .active { CallPip.shared.appOpened() }
            if now == .active || store.keepRunning { Sounds.shared.useAppSession() }
            Sounds.shared.keepAwake()
        }
    }
}

final class Delegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        Alerts.setUp()
        // Getting to know iOS takes a moment, which the first call shouldn't wait for.
        _ = SystemCalls.shared
        UIFont.useTwemoji()
        return true
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard let id = response.notification.request.content.userInfo["channelId"] as? String, !id.isEmpty else { return }
        let action = response.actionIdentifier
        if let reply = response as? UNTextInputNotificationResponse {
            // iOS keeps the app awake until this is done.
            let content = response.notification.request.content
            let original = content.userInfo["replyTo"] as? Int ?? 0
            return await Alerts.send(reply.userText, channelId: id, replyTo: original > 0 ? original : nil, title: content.title)
        }
        await MainActor.run {
            let store = Store.shared
            let ring = store.ringing?.channelId == id ? store.ringing : nil
            if action == Alerts.decline {
                if ring != nil { store.stopRinging() }
            } else if action == Alerts.answer, let ring {
                store.answer(ring)
            } else if ring == nil {
                // While it's still ringing, the call already fills the screen.
                store.open(id)
            }
        }
    }

    /** Messages have a banner of their own while the app is open, so this is only for calls. */
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        notification.request.content.categoryIdentifier == "call" ? [.banner, .list] : []
    }
}

struct Root: View {
    private var style: UIUserInterfaceStyle { Look.style(store.prefs.theme) }
    @State private var store = Store.shared
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        Group {
            switch store.phase {
            case .ready: Shell()
            case .connecting: Splash()
            case .loggedOut: AuthView()
            }
        }
        // The fonts have a fixed size, so draw everything again when the text size changes.
        .id(textSize)
        .onAppear { TopWindow.show(style) }
        .onChange(of: store.prefs.theme) { TopWindow.show(style) }
    }
}

private struct Splash: View {
    @State private var slow = false

    var body: some View {
        VStack(spacing: 18) {
            Image("Logo").resizable().frame(width: 84, height: 84)
            Text(slow ? "Still connecting. Check your internet connection." : "Connecting")
                .foregroundStyle(Color.soft)
                .multilineTextAlignment(.center)
            if slow {
                Button("Log out") { attempt { await Store.shared.logout() } }
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.rail)
        .task {
            try? await Task.sleep(for: .seconds(6))
            slow = true
        }
    }
}

struct Shell: View {
    @State private var store = Store.shared
    @Environment(\.horizontalSizeClass) private var width

    var body: some View {
        Group {
            if width == .regular {
                HStack(spacing: 0) {
                    HomeView().frame(width: 340)
                    Divider()
                    NavigationStack { detail }
                }
            } else {
                NavigationStack(path: $store.path) {
                    HomeView()
                        .toolbar(.hidden, for: .navigationBar)
                        .navigationDestination(for: Route.self) { route in
                            switch route {
                            case .channel(let id): ChannelScreen(id: id).id(id)
                            case .friends: FriendsView()
                            }
                        }
                }
                .onChange(of: store.path) { _, path in
                    if path.isEmpty { store.closed() }
                }
            }
        }
        .sheet(item: $store.sheet) { SheetContent(sheet: $0).font(.bro(.body)) }
    }

    @ViewBuilder private var detail: some View {
        if let id = store.channelId {
            ChannelScreen(id: id).id(id)
        } else if store.serverId == nil {
            FriendsView()
        } else {
            Empty(icon: "bubble.left.and.bubble.right", title: "Pick a conversation", text: "Choose a channel on the left.")
        }
    }
}

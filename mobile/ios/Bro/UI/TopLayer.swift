import SwiftUI

/**
 Incoming calls, message notifications, short notes, and calls that are popped
 out or fill the screen. They have a window of their own, so they stay on top of every sheet, photo picker and full-screen
 view, and can always be tapped.
 */
final class TopWindow: UIWindow {
    private(set) static var shared: TopWindow?

    /** The parts that take touches. Everything else goes to the app underneath. */
    fileprivate var areas: [UUID: CGRect] = [:]

    static func show(_ style: UIUserInterfaceStyle) {
        if shared == nil, let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first {
            let window = TopWindow(windowScene: scene)
            let host = UIHostingController(rootView: TopLayer())
            host.view.backgroundColor = .clear
            window.rootViewController = host
            window.backgroundColor = .clear
            window.windowLevel = .normal + 1
            window.isHidden = false
            shared = window
        }
        shared?.overrideUserInterfaceStyle = style
    }

    /** Closes any picker or full-screen view that's still open in the app. */
    static func closeLeftovers() {
        let windows = shared?.windowScene?.windows ?? []
        for case let root? in windows.filter({ !($0 is TopWindow) }).map(\.rootViewController) {
            if let open = root.presentedViewController, !open.isBeingDismissed { root.dismiss(animated: true) }
        }
    }

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        TopLayer.fills || CallWindow.shared.isFull || areas.values.contains { $0.contains(point) }
    }
}

struct TakesTouches: ViewModifier {
    @State private var id = UUID()

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { TopWindow.shared?.areas[id] = $0 }
            .onDisappear { TopWindow.shared?.areas[id] = nil }
    }
}

private struct TopLayer: View {
    /** An incoming call takes the whole screen, unless you're in another call. */
    static var fills: Bool { Store.shared.ringing != nil && !Store.shared.systemRings && Voice.shared.channelId == nil && !Voice.shared.joining }
    @State private var store = Store.shared
    @State private var window = CallWindow.shared
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        Color.clear
            .overlay { if window.isFull { FullCall().transition(.opacity) } }
            .overlay { if window.isPopped { Popout().transition(.scale(scale: 0.8).combined(with: .opacity)) } }
            .overlay(alignment: .top) {
                if store.ringing != nil && !store.systemRings && !Self.fills {
                    IncomingCall().modifier(TakesTouches()).transition(.move(edge: .top).combined(with: .opacity))
                } else if let banner = store.banner {
                    BannerView(banner: banner).modifier(TakesTouches()).id(banner.message.id).transition(.move(edge: .top).combined(with: .opacity))
                }
            }
            .overlay(alignment: .bottom) {
                if let toast = store.toast {
                    Text(toast.text)
                        .font(.bro(.subheadline, .medium))
                        .foregroundStyle(toast.bad ? Color.white : Color.goInk)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 11)
                        .background(toast.bad ? Color.danger : Color.go, in: RoundedRectangle(cornerRadius: 14))
                        .modifier(TakesTouches())
                        .padding(.horizontal, 20)
                        .padding(.bottom, 80)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                        .onTapGesture { store.toast = nil }
                }
            }
            .overlay {
                if let ring = store.ringing, Self.fills { RingingScreen(ring: ring).transition(.opacity) }
            }
            .font(.bro(.body))
            .tint(.accentText)
            .id(textSize)
    }
}

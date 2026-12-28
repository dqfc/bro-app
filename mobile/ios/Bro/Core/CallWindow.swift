import Observation
import SwiftUI
import WebRTC

/** Someone in the call, or the screen they're sharing. */
struct CallTile: Identifiable {
    var v: VoiceState
    var screen: Bool
    var id: String { screen ? "\(v.connId)-screen" : v.connId }

    @MainActor var isMe: Bool { v.connId == Store.shared.connId }
    @MainActor var user: User? { Store.shared.users[v.userId] }
    @MainActor var name: String { "\(user?.displayName ?? "Unknown")\(isMe ? " (you)" : "")" }

    /** Their video, if we're getting it. */
    @MainActor var track: RTCVideoTrack? {
        let voice = Voice.shared
        guard voice.channelId == v.channelId else { return nil }
        if screen { return isMe ? voice.localScreen : v.screen ? voice.remote[v.connId]?.screen : nil }
        return isMe ? voice.localCamera : v.camera ? voice.remote[v.connId]?.camera : nil
    }

    @MainActor static func all(in channelId: String?) -> [CallTile] {
        guard let channelId else { return [] }
        return Store.shared.voice.filter { $0.channelId == channelId }.flatMap { v in
            (v.screen ? [CallTile(v: v, screen: true)] : []) + [CallTile(v: v, screen: false)]
        }
    }
}

/** Where the call is shown: in its chat, floating over the app, or on the whole screen. */
@MainActor
@Observable
final class CallWindow {
    static let shared = CallWindow()

    enum Place { case chat, popped, full }
    private(set) var place = Place.chat
    /** Where to go back to from the whole screen. */
    @ObservationIgnored private var before = Place.chat
    /** The tile that was picked to be big. */
    var focus: String?
    /** How tall the call is in its chat, once someone has dragged it. */
    var height: CGFloat?
    /** How big the floating window is, whatever its shape, and where its middle is. */
    var scale: CGFloat = 190
    var spot: CGPoint?
    /** Each video's width compared to its height. */
    private(set) var shapes: [String: CGFloat] = [:]
    @ObservationIgnored private var last: String?

    private init() {}

    var isFull: Bool { place == .full && Voice.shared.channelId != nil }
    var isPopped: Bool { place == .popped && Voice.shared.channelId != nil }

    var focused: CallTile? {
        focus.flatMap { id in CallTile.all(in: Voice.shared.channelId).first { $0.id == id } }
    }

    /** What's most worth watching when there's only room for one. Nothing if there's no video. */
    var stage: CallTile? {
        if let focused { return focused }
        let tiles = CallTile.all(in: Voice.shared.channelId).filter { $0.track != nil }
        let theirs = tiles.filter { !$0.isMe }
        let pick = theirs.first { $0.screen }
            ?? theirs.first { Voice.shared.speaking.contains($0.v.connId) }
            ?? theirs.first { $0.id == last }
            ?? theirs.first
            ?? tiles.first { !$0.screen }
        last = pick?.id
        return pick
    }

    func shape(of tile: CallTile?) -> CGFloat {
        guard let tile else { return 1.4 }
        return min(2.3, max(0.45, shapes[tile.id] ?? (tile.track == nil ? 1.2 : tile.screen ? 1.6 : 0.75)))
    }

    func measured(_ id: String, _ size: CGSize) {
        guard size.width > 0, size.height > 0 else { return }
        let shape = size.width / size.height
        if shapes[id] != shape { shapes[id] = shape }
    }

    func fill() {
        // With only one thing to watch, go straight to it.
        if focused == nil {
            let videos = CallTile.all(in: Voice.shared.channelId).filter { $0.track != nil && !$0.isMe }
            focus = videos.count == 1 ? videos[0].id : nil
        }
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes { scene.windows.forEach { $0.endEditing(true) } }
        before = place
        move(.full)
    }

    func shrink() { move(before) }
    func popOut() { move(.popped) }
    func putBack() { move(.chat) }

    /** Something else was opened, which the call shouldn't cover. */
    func stepAside() {
        if isFull { popOut() }
    }

    private func move(_ to: Place) { withAnimation(.easeInOut(duration: 0.22)) { place = to } }

    func reset() {
        place = .chat
        focus = nil
        spot = nil
        shapes = [:]
        last = nil
    }
}

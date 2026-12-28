import AVKit
import SwiftUI
import WebRTC

/** Everyone in a call. `alone` means it has the whole screen to itself. */
struct CallView: View {
    var channel: Channel
    var full: Bool
    /** How much height the chat has in all. */
    var room: CGFloat = 700
    var alone = false
    @State private var store = Store.shared
    @State private var voice = Voice.shared
    @State private var window = CallWindow.shared
    /** How tall it was when a finger went down on the handle. */
    @State private var from: CGFloat?

    var body: some View {
        let inCall = voice.channelId == channel.id
        let away = inCall && !alone && window.place != .chat
        let tiles = CallTile.all(in: channel.id)
        // Just pictures of everyone, until there's something to watch.
        let faces = !tiles.contains { $0.screen || $0.v.camera }
        let focused = inCall && !faces && !away ? tiles.first { $0.id == window.focus } : nil

        VStack(spacing: 10) {
            if away {
                VStack(spacing: 10) {
                    if window.place == .popped {
                        Text("This call is in its own window").foregroundStyle(Color.soft)
                        Button("Put it back here") { window.putBack() }.font(.bro(.body, .semibold))
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if tiles.isEmpty {
                VStack(spacing: 8) {
                    Image(systemName: "phone").font(.bro(.largeTitle)).foregroundStyle(Color.soft)
                    Text("Nobody's here yet").font(.bro(.title3, .bold))
                    Text("Join, and anyone in the server can hop in with you.").foregroundStyle(Color.soft).multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity, maxHeight: full ? .infinity : nil)
            } else if let focused {
                tile(focused, live: true, big: true).frame(maxHeight: .infinity)
                let rest = HStack(spacing: 8) { ForEach(tiles.filter { $0.id != focused.id }) { tile($0, live: true, big: false).frame(width: 130, height: 90) } }
                // Centered, and only scrolls if there isn't room for everyone.
                if tiles.count > 1 && (full || height(true) > 300) {
                    ViewThatFits(in: .horizontal) {
                        rest
                        ScrollView(.horizontal) { rest }.scrollIndicators(.hidden)
                    }
                    .frame(height: 90)
                }
            } else {
                GeometryReader { space in
                    let gap: CGFloat = faces ? 22 : 10
                    let face = min(120, max(60, space.size.height * 0.7))
                    let fit = faces ? nil : Self.fit(tiles.count, space.size, gap)
                    let across = fit?.across ?? min(max(1, Int((space.size.width + gap) / (face + gap))), tiles.count)
                    let rows = stride(from: 0, to: tiles.count, by: across).map { Array(tiles[$0..<min($0 + across, tiles.count)]) }
                    ScrollView {
                        VStack(spacing: gap) {
                            ForEach(rows, id: \.first?.id) { row in
                                HStack(spacing: gap) {
                                    ForEach(row) { t in
                                        if let fit {
                                            tile(t, live: inCall, big: false).frame(width: fit.size.width, height: fit.size.height)
                                        } else {
                                            CallFace(v: t.v, live: inCall, size: face)
                                        }
                                    }
                                }
                            }
                        }
                        .padding(.vertical, faces ? 8 : 0)
                        .frame(maxWidth: .infinity, minHeight: space.size.height)
                    }
                    .scrollBounceBehavior(.basedOnSize)
                }
            }
            if inCall {
                CallControls()
            } else {
                BigButton(title: voice.joining ? "Joining" : "Join call", busy: voice.joining) { voice.join(channel.id) }.frame(maxWidth: 280)
            }
            if inCall && !alone { edge(focused != nil).frame(height: 30) }
        }
        .padding([.horizontal, .top], 12)
        .padding(.bottom, inCall && !alone ? 4 : 12)
        .frame(maxWidth: .infinity)
        .frame(height: full ? nil : inCall ? height(focused != nil) : min(230, limit))
        .frame(maxHeight: full ? .infinity : nil)
        .background { if inCall && !alone && !away { PipSource() } }
        .background(Color.rail)
    }

    /** Leaves room for some of the chat. */
    private var limit: CGFloat { max(190, room - 170) }

    private func height(_ focused: Bool) -> CGFloat {
        if window.place == .popped { return 170 }
        return min(limit, max(190, window.height ?? (focused ? 410 : 260)))
    }

    /** The biggest tiles that let everyone be seen at once. */
    static func fit(_ count: Int, _ space: CGSize, _ gap: CGFloat) -> (across: Int, size: CGSize) {
        var best = (across: 1, size: CGSize.zero)
        for across in 1...max(1, count) {
            let rows = CGFloat((count + across - 1) / across)
            let width = (space.width - gap * CGFloat(across - 1)) / CGFloat(across)
            let height = (space.height - gap * (rows - 1)) / rows
            let size = CGSize(width: min(width, height * 1.7), height: min(height, width))
            if size.width > 0, size.height > 0, size.width * size.height > best.size.width * best.size.height { best = (across, size) }
        }
        if best.size.width >= 110 && best.size.height >= 76 { return best }
        // Too many for that, so these scroll.
        let across = min(count, max(1, Int((space.width + gap) / (150 + gap))))
        let width = max(0, space.width - gap * CGFloat(across - 1)) / CGFloat(across)
        return (across, CGSize(width: width, height: width * 0.68))
    }

    /** Below the call: buttons to move it elsewhere, and a handle to drag it bigger or smaller. */
    private func edge(_ focused: Bool) -> some View {
        HStack {
            if window.place == .chat { small("pip.enter", "Pop out") { window.popOut() } }
            Spacer()
            if window.place == .chat { small("arrow.up.left.and.arrow.down.right", "Full screen") { window.fill() } }
        }
        .overlay {
            if !full && window.place == .chat {
                Capsule().fill(Color.soft.opacity(0.55)).frame(width: 44, height: 5)
                    .frame(width: 160, height: 36)
                    .contentShape(Rectangle())
                    .onTapGesture(count: 2) { withAnimation { window.height = nil } }
                    .highPriorityGesture(
                        DragGesture(minimumDistance: 2, coordinateSpace: .global)
                            .onChanged { drag in
                                let start = from ?? height(focused)
                                from = start
                                window.height = min(limit, max(190, start + drag.translation.height))
                            }
                            .onEnded { _ in from = nil }
                    )
                    .accessibilityElement()
                    .accessibilityLabel("Size of the call")
                    .accessibilityAdjustableAction { window.height = min(limit, max(190, height(focused) + ($0 == .increment ? 60 : -60))) }
            }
        }
    }

    private func small(_ icon: String, _ label: String, run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Image(systemName: icon).font(.system(size: 16, weight: .semibold)).foregroundStyle(Color.soft).frame(width: 48, height: 34).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private func tile(_ t: CallTile, live: Bool, big: Bool) -> some View {
        let connected = t.isMe || voice.connected[t.v.connId] == true
        return Button { withAnimation(.easeInOut(duration: 0.2)) { window.focus = big ? nil : t.id } } label: {
            ZStack {
                Color.field
                if live, let track = t.track {
                    VideoView(track: track, fill: !t.screen && !big, mirror: t.isMe && !t.screen && voice.frontCamera) { window.measured(t.id, $0) }
                } else if t.screen {
                    Text(live ? "Loading screen" : "Join to watch").font(.bro(.footnote)).foregroundStyle(Color.soft)
                } else {
                    Avatar(user: t.user, size: big ? 110 : 60)
                }
            }
            .overlay(alignment: .bottomLeading) {
                HStack(spacing: 5) {
                    if t.v.deafened { Headphones(off: true) } else if t.v.muted && !t.screen { Image(systemName: "mic.slash.fill") }
                    Text(t.screen ? "\(t.name): screen" : t.name).lineLimit(1)
                    if live && !connected { Text("connecting").italic() }
                }
                .font(.bro(.caption1, .medium))
                .foregroundStyle(.white)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(.black.opacity(0.55), in: Capsule())
                .padding(6)
            }
            .clipShape(RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.go, lineWidth: !t.screen && voice.speaking.contains(t.v.connId) ? 3 : 0))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(big ? "Back to everyone" : "Focus on \(t.name)")
    }
}

/** Someone without a camera on. The ring means they're talking, and they're faded until they've connected. */
struct CallFace: View {
    var v: VoiceState
    var live: Bool
    var size: CGFloat
    var back = Color.rail
    @State private var store = Store.shared
    @State private var voice = Voice.shared

    var body: some View {
        let user = store.users[v.userId]
        let isMe = v.connId == store.connId
        let waiting = live && !isMe && voice.connected[v.connId] != true
        return Picture(id: user?.id ?? "?", name: user?.displayName ?? "?", url: user?.avatarUrl, size: size, round: true)
            .opacity(waiting ? 0.45 : 1)
            .overlay { Circle().inset(by: -5).stroke(Color.go, lineWidth: voice.speaking.contains(v.connId) ? 4 : 0) }
            .overlay(alignment: .bottomTrailing) {
                if v.deafened || v.muted {
                    Group { if v.deafened { Headphones(off: true) } else { Image(systemName: "mic.slash.fill") } }
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 30, height: 30)
                        .background(Color.danger, in: Circle())
                        .overlay(Circle().stroke(back, lineWidth: 3))
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel([user?.displayName ?? "Unknown", isMe ? "you" : nil, waiting ? "connecting" : nil, v.deafened ? "deafened" : v.muted ? "muted" : nil].compactMap { $0 }.joined(separator: ", "))
    }
}

/** Mute, camera, screen and so on, for the call you're in. */
struct CallControls: View {
    @State private var store = Store.shared
    @State private var voice = Voice.shared

    var body: some View {
        let silent = voice.muted || voice.deafened
        return HStack(spacing: voice.cameraOn ? 5 : 9) {
            control(silent ? "mic.slash.fill" : "mic.fill", silent ? "Unmute" : "Mute", lit: silent) { voice.toggleMute() }
            control(voice.deafened ? nil : "headphones", voice.deafened ? "Undeafen" : "Deafen", lit: voice.deafened) { voice.toggleDeafen() }
            control(voice.cameraOn ? "video.fill" : "video.slash.fill", voice.cameraOn ? "Turn camera off" : "Turn camera on", lit: voice.cameraOn) { voice.toggleCamera() }
            if voice.cameraOn { control("arrow.triangle.2.circlepath.camera.fill", "Switch camera", lit: false) { voice.flipCamera() } }
            screenControl
            RoutePicker().frame(width: 48, height: 48).background(Color.field, in: Circle()).accessibilityLabel("Speaker or headphones")
            Button { voice.leave() } label: {
                Image(systemName: "phone.down.fill").foregroundStyle(.white).frame(width: 48, height: 48).background(Color.danger, in: Circle())
            }
            .accessibilityLabel("Leave call")
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private var screenControl: some View {
        if voice.screenOn {
            control("rectangle.on.rectangle.slash.fill", "Stop sharing your screen", lit: true) { voice.stopScreen() }
        } else if BroadcastPicker.extensionId != nil {
            Image(systemName: "rectangle.on.rectangle")
                .foregroundStyle(Color.ink)
                .frame(width: 48, height: 48)
                .background(Color.field, in: Circle())
                .accessibilityHidden(true)
                .overlay { BroadcastPicker().frame(width: 48, height: 48) }
        } else {
            control("rectangle.on.rectangle", "Share your screen", lit: false) {
                store.say("Screen sharing was left out when this app was installed. Install it again and keep its app extension.", bad: true)
            }
        }
    }

    /** No icon means crossed-out headphones. */
    private func control(_ icon: String?, _ label: String, lit: Bool, run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Group { if let icon { Image(systemName: icon) } else { Headphones(off: true) } }
                .foregroundStyle(lit ? Color.goInk : Color.ink)
                .frame(width: 48, height: 48)
                .background(lit ? Color.go : Color.field, in: Circle())
        }
        .accessibilityLabel(label)
    }
}

/** The system's own menu for choosing where sound comes out. */
private struct RoutePicker: UIViewRepresentable {
    func makeUIView(context: Context) -> AVRoutePickerView {
        let view = AVRoutePickerView()
        view.tintColor = .label
        view.activeTintColor = .label
        return view
    }
    func updateUIView(_ view: AVRoutePickerView, context: Context) {}
}

struct VideoView: UIViewRepresentable {
    var track: RTCVideoTrack
    var fill: Bool
    var mirror: Bool
    /** Told how big the video is, and again if that changes. */
    var measured: (CGSize) -> Void = { _ in }

    final class Coordinator: NSObject, RTCVideoViewDelegate {
        var track: RTCVideoTrack?
        var measured: (CGSize) -> Void = { _ in }
        func videoView(_ view: RTCVideoRenderer, didChangeVideoSize size: CGSize) {
            DispatchQueue.main.async { self.measured(size) }
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> RTCMTLVideoView {
        let view = RTCMTLVideoView(frame: .zero)
        view.clipsToBounds = true
        // Taps are for the button around it.
        view.isUserInteractionEnabled = false
        view.delegate = context.coordinator
        return view
    }

    func updateUIView(_ view: RTCMTLVideoView, context: Context) {
        view.videoContentMode = fill ? .scaleAspectFill : .scaleAspectFit
        view.transform = mirror ? CGAffineTransform(scaleX: -1, y: 1) : .identity
        context.coordinator.measured = measured
        guard context.coordinator.track !== track else { return }
        context.coordinator.track?.remove(view)
        context.coordinator.track = track
        track.add(view)
    }

    static func dismantleUIView(_ view: RTCMTLVideoView, coordinator: Coordinator) {
        coordinator.track?.remove(view)
        coordinator.track = nil
    }
}

/** Someone's calling. */
struct RingingScreen: View {
    var ring: Ringing
    @State private var store = Store.shared

    var body: some View {
        let group = store.channel(ring.channelId).flatMap { $0.isGroup ? $0 : nil }
        VStack(spacing: 0) {
            Spacer()
            Avatar(user: store.users[ring.fromUserId], size: 132)
            Text(store.name(ring.fromUserId))
                .font(.bro(size: 29, .bold))
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .padding(.top, 22)
            Text(group.map { "Calling \(store.title($0))" } ?? "Is calling you").font(.bro(.body)).foregroundStyle(Color.soft).lineLimit(2).padding(.top, 6)
            Spacer()
            HStack {
                Spacer()
                button("Decline", "phone.down.fill", .white, .danger) { store.stopRinging() }
                Spacer()
                button("Answer", "phone.fill", .goInk, .go) { store.answer(ring) }
                Spacer()
            }
            .frame(maxWidth: 380)
        }
        .foregroundStyle(Color.ink)
        .padding(28)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.rail.ignoresSafeArea())
        .accessibilityAddTraits(.isModal)
        .onAppear {
            // The keyboard would cover the buttons.
            for case let scene as UIWindowScene in UIApplication.shared.connectedScenes { scene.windows.forEach { $0.endEditing(true) } }
        }
    }

    private func button(_ label: String, _ icon: String, _ ink: Color, _ back: Color, run: @escaping () -> Void) -> some View {
        Button(action: run) {
            VStack(spacing: 8) {
                Image(systemName: icon).font(.system(size: 30)).foregroundStyle(ink).frame(width: 76, height: 76).background(back, in: Circle())
                Text(label).font(.bro(.footnote)).foregroundStyle(Color.soft)
            }
        }
        .buttonStyle(.plain)
    }
}

/** The small version, for when you're already in another call. */
struct IncomingCall: View {
    @State private var store = Store.shared

    var body: some View {
        if let ring = store.ringing, let channel = store.channel(ring.channelId) {
            HStack(spacing: 12) {
                Avatar(user: store.users[ring.fromUserId], size: 48)
                VStack(alignment: .leading, spacing: 2) {
                    Text(store.name(ring.fromUserId)).font(.bro(.body, .bold)).lineLimit(1)
                    Text(channel.isGroup ? "Calling \(store.title(channel))" : "Is calling you").font(.bro(.footnote)).foregroundStyle(Color.soft).lineLimit(1)
                }
                Spacer()
                Button { store.stopRinging() } label: {
                    Image(systemName: "phone.down.fill").foregroundStyle(.white).frame(width: 50, height: 50).background(Color.danger, in: Circle())
                }
                .accessibilityLabel("Decline")
                Button {
                    store.answer(ring)
                } label: {
                    Image(systemName: "phone.fill").foregroundStyle(Color.goInk).frame(width: 50, height: 50).background(Color.go, in: Circle())
                }
                .accessibilityLabel("Answer")
            }
            .buttonStyle(.plain)
            .padding(14)
            .background(Color.field, in: RoundedRectangle(cornerRadius: 22))
            .shadow(color: .black.opacity(0.3), radius: 18, y: 6)
            .padding(.horizontal, 10)
        }
    }
}

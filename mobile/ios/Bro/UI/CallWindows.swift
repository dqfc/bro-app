import SwiftUI
import WebRTC

/** One of the round buttons drawn over a call. */
struct OverButton: View {
    var icon: String
    var label: String
    var size: CGFloat = 44
    var back: Color = .black.opacity(0.55)
    var run: () -> Void

    var body: some View {
        Button(action: run) {
            Image(systemName: icon)
                .font(.system(size: size * 0.38, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: size, height: size)
                .background(back, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/** Someone's video by itself, or their picture if there isn't any. */
struct StageView: View {
    var tile: CallTile
    @State private var voice = Voice.shared

    var body: some View {
        if let track = tile.track {
            VideoView(track: track, fill: false, mirror: tile.isMe && !tile.screen && voice.frontCamera) { CallWindow.shared.measured(tile.id, $0) }
        } else if tile.screen {
            Text("Loading screen").font(.bro(.footnote)).foregroundStyle(.white.opacity(0.7))
        } else {
            Avatar(user: tile.user, size: 72)
        }
    }
}

/** Tells picture in picture where the call is. */
struct PipSource: UIViewRepresentable {
    final class Spot: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { CallPip.shared.appeared(self) } else { CallPip.shared.gone(self) }
        }
    }

    func makeUIView(context: Context) -> Spot {
        let view = Spot()
        view.isUserInteractionEnabled = false
        return view
    }
    func updateUIView(_ view: Spot, context: Context) {}
}

/** The call in a small window of its own, over the rest of the app. */
struct Popout: View {
    @State private var window = CallWindow.shared
    @State private var voice = Voice.shared
    @State private var buttons = true
    /** Where the window was, and how big, when a finger went down. */
    @State private var from: (spot: CGPoint, scale: CGFloat)?
    @State private var pinching = false

    private static let smallest = CGSize(width: 136, height: 100)

    private func size(_ scale: CGFloat, _ shape: CGFloat, in space: CGSize) -> CGSize {
        let width = scale * sqrt(shape), height = scale / sqrt(shape)
        let fit = min(1, (space.width - 16) / width, space.height * 0.8 / height)
        return CGSize(width: max(Self.smallest.width, width * fit), height: max(Self.smallest.height, height * fit))
    }

    /** Keeps all of it on the screen. */
    private func inside(_ spot: CGPoint, _ size: CGSize, _ space: CGSize) -> CGPoint {
        let x = size.width / 2 + 8, y = size.height / 2 + 8
        return CGPoint(x: min(max(spot.x, x), max(x, space.width - x)), y: min(max(spot.y, y), max(y, space.height - y)))
    }

    var body: some View {
        GeometryReader { geometry in
            let space = geometry.size
            let tile = window.stage
            let shape = window.shape(of: tile)
            let size = size(window.scale, shape, in: space)
            let spot = inside(window.spot ?? CGPoint(x: space.width, y: size.height / 2 + 230), size, space)

            ZStack {
                Color.black
                if let tile { StageView(tile: tile).id(tile.id) } else { faces }
            }
            .frame(width: size.width, height: size.height)
            .background(PipSource())
            .contentShape(Rectangle())
            .onTapGesture { withAnimation(.easeOut(duration: 0.15)) { buttons.toggle() } }
            .overlay { if buttons { controls(spot, size, space, shape) } }
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(.white.opacity(0.18), lineWidth: 1))
            .shadow(color: .black.opacity(0.35), radius: 14, y: 5)
            .modifier(TakesTouches())
            .gesture(
                DragGesture(minimumDistance: 4, coordinateSpace: .global)
                    .onChanged { drag in
                        guard !pinching else { return }
                        let start = from ?? (spot, window.scale)
                        from = start
                        window.spot = inside(CGPoint(x: start.spot.x + drag.translation.width, y: start.spot.y + drag.translation.height), size, space)
                    }
                    .onEnded { _ in if !pinching { from = nil } }
            )
            .simultaneousGesture(
                MagnifyGesture()
                    .onChanged { pinch in
                        let start = from ?? (spot, window.scale)
                        from = start
                        pinching = true
                        window.spot = spot
                        window.scale = min(900, max(120, start.scale * pinch.magnification))
                    }
                    .onEnded { _ in
                        pinching = false
                        from = nil
                    }
            )
            .position(spot)
            .task(id: buttons) {
                // Out of the way once you've seen them.
                guard buttons, !UIAccessibility.isVoiceOverRunning else { return }
                try? await Task.sleep(for: .seconds(5))
                if !Task.isCancelled { withAnimation { buttons = false } }
            }
        }
    }

    private var faces: some View {
        let people = CallTile.all(in: voice.channelId)
        return HStack(spacing: 14) {
            ForEach(people.prefix(people.count == 3 ? 3 : 2)) { CallFace(v: $0.v, live: true, size: people.count == 3 ? 44 : 54, back: .black) }
            if people.count > 3 { Text("+\(people.count - 2)").font(.bro(.headline)).foregroundStyle(.white) }
        }
        .padding(.bottom, buttons ? 14 : 0)
    }

    private func controls(_ spot: CGPoint, _ size: CGSize, _ space: CGSize, _ shape: CGFloat) -> some View {
        let silent = voice.muted || voice.deafened
        return VStack {
            HStack {
                OverButton(icon: "pip.exit", label: "Put the call back in its chat", size: 36) {
                    window.putBack()
                    if let id = voice.channelId { Store.shared.open(id) }
                }
                Spacer()
                OverButton(icon: "arrow.up.left.and.arrow.down.right", label: "Full screen", size: 36) { window.fill() }
            }
            Spacer()
            HStack {
                OverButton(icon: silent ? "mic.slash.fill" : "mic.fill", label: silent ? "Unmute" : "Mute", size: 36) { voice.toggleMute() }
                Spacer()
                OverButton(icon: "phone.down.fill", label: "Leave call", size: 36, back: .danger) { voice.leave() }
                Spacer()
                Color.clear
                    .frame(width: 36, height: 36)
                    .overlay { Grip().stroke(.white, style: StrokeStyle(lineWidth: 2.5, lineCap: .round)).shadow(color: .black, radius: 2).padding(9).allowsHitTesting(false) }
                    .overlay {
                        Color.clear.contentShape(Rectangle()).highPriorityGesture(
                            DragGesture(minimumDistance: 1, coordinateSpace: .global)
                                .onChanged { drag in
                                    let start = from ?? (spot, window.scale)
                                    from = start
                                    let old = self.size(start.scale, shape, in: space)
                                    let grow = max(drag.translation.width, drag.translation.height * shape)
                                    window.scale = min(900, max(120, (old.width + grow) / sqrt(shape)))
                                    // The opposite corner stays where it is.
                                    let now = self.size(window.scale, shape, in: space)
                                    window.spot = CGPoint(x: start.spot.x + (now.width - old.width) / 2, y: start.spot.y + (now.height - old.height) / 2)
                                }
                                .onEnded { _ in from = nil }
                        )
                    }
                    .accessibilityElement()
                    .accessibilityLabel("Window size")
                    .accessibilityAdjustableAction { window.scale = min(900, max(120, window.scale * ($0 == .increment ? 1.2 : 1 / 1.2))) }
            }
        }
        .padding(6)
        .transition(.opacity)
    }
}

/** The lines in a window's corner that say you can drag it. */
private struct Grip: Shape {
    func path(in r: CGRect) -> Path {
        Path { p in
            for part in [0.0, 0.5] {
                p.move(to: CGPoint(x: r.maxX, y: r.minY + r.height * part))
                p.addLine(to: CGPoint(x: r.minX + r.width * part, y: r.maxY))
            }
        }
    }
}

/** The call on the whole screen: everyone, or just the one that was picked. */
struct FullCall: View {
    @State private var window = CallWindow.shared
    @State private var voice = Voice.shared
    @State private var store = Store.shared
    @State private var buttons = true
    @State private var turned = false

    var body: some View {
        let tile = window.focused
        ZStack {
            (tile == nil ? Color.rail : Color.black).ignoresSafeArea()
            if let tile {
                Zoomable { withAnimation(.easeOut(duration: 0.15)) { buttons.toggle() } } content: { StageView(tile: tile) }
                    .id(tile.id)
                    .ignoresSafeArea()
                if buttons {
                    VStack {
                        bar(tile)
                        Spacer()
                        CallControls().padding(.bottom, 10)
                    }
                    .background(alignment: .top) { shade(.top) }
                    .background(alignment: .bottom) { shade(.bottom) }
                    .transition(.opacity)
                }
            } else if let channel = store.channel(voice.channelId) {
                VStack(spacing: 0) {
                    bar(nil)
                    CallView(channel: channel, full: true, alone: true)
                }
            }
        }
        .background(PipSource().ignoresSafeArea())
        .statusBarHidden(tile != nil && !buttons)
        .persistentSystemOverlays(tile != nil && !buttons ? .hidden : .automatic)
        .accessibilityAddTraits(.isModal)
        .task(id: "\(buttons) \(tile?.id ?? "")") {
            guard tile != nil, buttons, !UIAccessibility.isVoiceOverRunning else { return }
            try? await Task.sleep(for: .seconds(5))
            if !Task.isCancelled { withAnimation { buttons = false } }
        }
        .onChange(of: tile?.id) { _, now in
            buttons = true
            if now == nil && turned { turn() }
        }
        .onDisappear { if turned { turn() } }
    }

    private func bar(_ tile: CallTile?) -> some View {
        HStack(spacing: 8) {
            OverButton(icon: "arrow.down.right.and.arrow.up.left", label: "Leave full screen") { window.shrink() }
            Text(tile.map { $0.screen ? "\($0.name): screen" : $0.name } ?? store.channel(voice.channelId).map { store.title($0) } ?? "")
                .font(.bro(.headline))
                .foregroundStyle(tile == nil ? Color.ink : .white)
                .lineLimit(1)
                .frame(maxWidth: .infinity)
            if let tile {
                if UIDevice.current.userInterfaceIdiom == .phone && (turned || window.shape(of: tile) > 1.2) {
                    OverButton(icon: "rotate.right", label: turned ? "Turn back" : "Turn sideways") { turn() }
                }
                if CallTile.all(in: voice.channelId).count > 1 {
                    OverButton(icon: "square.grid.2x2.fill", label: "Show everyone") { withAnimation { window.focus = nil } }
                }
            }
            OverButton(icon: "pip.enter", label: "Pop out") { window.popOut() }
        }
        .padding(.horizontal, 12)
        .padding(.top, 6)
    }

    /** Works even with the phone's rotation lock on. */
    private func turn() {
        turned.toggle()
        let way: UIInterfaceOrientationMask = turned ? .landscapeRight : .portrait
        TopWindow.shared?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: way)) { print("Couldn't turn the screen:", $0) }
    }

    private func shade(_ edge: UnitPoint) -> some View {
        LinearGradient(colors: [.black.opacity(0.6), .clear], startPoint: edge, endPoint: edge == .top ? .bottom : .top)
            .frame(height: 130)
            .ignoresSafeArea()
            .allowsHitTesting(false)
    }
}

/** Pinch or double-tap to look closer, and drag to look around. */
private struct Zoomable<Content: View>: View {
    var tapped: () -> Void
    @ViewBuilder var content: Content
    @State private var scale: CGFloat = 1
    @State private var settled: CGFloat = 1
    @State private var offset = CGSize.zero
    @State private var moved = CGSize.zero

    var body: some View {
        GeometryReader { space in
            content
                .frame(width: space.size.width, height: space.size.height)
                .scaleEffect(scale)
                .offset(offset)
                .contentShape(Rectangle())
                .onTapGesture(count: 2) {
                    withAnimation {
                        if scale > 1 { reset() } else {
                            scale = 2.5
                            settled = 2.5
                        }
                    }
                }
                .onTapGesture(perform: tapped)
                .gesture(
                    DragGesture()
                        .onChanged { if scale > 1 { offset = inside(CGSize(width: moved.width + $0.translation.width, height: moved.height + $0.translation.height), space.size) } }
                        .onEnded { _ in moved = offset }
                )
                .simultaneousGesture(
                    MagnifyGesture()
                        .onChanged {
                            scale = min(6, max(1, settled * $0.magnification))
                            offset = inside(offset, space.size)
                        }
                        .onEnded { _ in
                            settled = scale
                            moved = offset
                        }
                )
        }
        .clipped()
    }

    private func inside(_ to: CGSize, _ space: CGSize) -> CGSize {
        let x = space.width * (scale - 1) / 2, y = space.height * (scale - 1) / 2
        return CGSize(width: min(x, max(-x, to.width)), height: min(y, max(-y, to.height)))
    }

    private func reset() {
        scale = 1
        settled = 1
        offset = .zero
        moved = .zero
    }
}

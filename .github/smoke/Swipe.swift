import SwiftUI

/** Dragging a message left replies to it. Scrolling up and down carries on as usual. */
let swipeVariant = ProcessInfo.processInfo.environment["BRO_SWIPE"] ?? "now"
func note(_ s: String) { NSLog("SWIPE %@ %@", swipeVariant, s) }

struct SwipeToReply: ViewModifier {
    var on = true
    var message: Message
    @State private var offset: CGFloat = 0
    private static let far: CGFloat = 56

    func body(content: Content) -> some View {
        content
            .offset(x: offset)
            .background(alignment: .trailing) {
                Image(systemName: "arrowshape.turn.up.left.fill")
                    .foregroundStyle(offset <= -Self.far ? Color.accentText : Color.soft)
                    .opacity(min(1, -offset / Self.far))
                    .padding(.trailing, 20)
                    .accessibilityHidden(true)
            }
            .modifier(SwipeLeft(on: on, moved: move, ended: end))
    }

    private func move(_ x: CGFloat) {
        let next = min(0, max(-80, x))
        if next <= -Self.far, offset > -Self.far { UIImpactFeedbackGenerator(style: .medium).impactOccurred() }
        offset = next
    }

    private func end(_ finished: Bool) {
        if finished, offset <= -Self.far {
            Store.shared.editing = nil
            Store.shared.replyingTo[message.channelId] = message
        }
        withAnimation(.snappy) { offset = 0 }
    }
}

private struct SwipeLeft: ViewModifier {
    var on: Bool
    var moved: (CGFloat) -> Void
    var ended: (Bool) -> Void

    func body(content: Content) -> some View {
        if !on { content } else if #available(iOS 18, *), swipeVariant != "drag" {
            content.gesture(SwipePan(moved: moved, ended: ended))
        } else {
            content.modifier(SwipeDrag(moved: moved, ended: ended))
        }
    }
}

/** SwiftUI's own drags can hold up scrolling on iOS 18 and later. This one never starts unless the finger goes left. */
@available(iOS 18, *)
private struct SwipePan: UIGestureRecognizerRepresentable {
    var moved: (CGFloat) -> Void
    var ended: (Bool) -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return true }
            let speed = pan.velocity(in: nil)
            note("begin? \(speed) moved \(pan.translation(in: nil))")
            return speed.x < 0 && -speed.x > abs(speed.y) * 1.5
        }

        /** Code blocks scroll sideways themselves. */
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            var view = touch.view
            while let current = view {
                if let scroll = current as? UIScrollView, scroll.contentSize.width > scroll.bounds.width + 1 { note("refused by \(type(of: scroll)) \(scroll.contentSize) \(scroll.bounds)"); return false }
                view = current.superview
            }
            note("touch in \(touch.view.map { String(describing: type(of: $0)) } ?? "nothing")")
            return true
        }

        func gestureRecognizer(_ a: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith b: UIGestureRecognizer) -> Bool {
            note("with \(type(of: b)) \(b.state.rawValue)")
            return swipeVariant == "simul"
        }

        func gestureRecognizer(_ a: UIGestureRecognizer, shouldBeRequiredToFailBy b: UIGestureRecognizer) -> Bool {
            swipeVariant == "first" && b is UIPanGestureRecognizer
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        return pan
    }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        if pan.state != .changed { note("state \(pan.state.rawValue) at \(pan.translation(in: nil))") }
        switch pan.state {
        case .began, .changed: moved(pan.translation(in: nil).x)
        case .ended: ended(true)
        case .cancelled, .failed: ended(false)
        default: break
        }
    }
}

private struct SwipeDrag: ViewModifier {
    var moved: (CGFloat) -> Void
    var ended: (Bool) -> Void
    @GestureState private var held = false
    @State private var sideways: Bool?

    func body(content: Content) -> some View {
        content
            .simultaneousGesture(
                DragGesture(minimumDistance: 20)
                    .updating($held) { _, held, _ in held = true }
                    .onChanged { drag in
                        let by = drag.translation
                        if sideways == nil { sideways = by.width < 0 && -by.width > abs(by.height) * 1.5 }
                        if sideways == true { moved(by.width) }
                    }
                    .onEnded { _ in if sideways == true { ended(true) } }
            )
            // Scrolling can take over without the drag ever ending.
            .onChange(of: held) { _, now in
                guard !now else { return }
                sideways = nil
                ended(false)
            }
    }
}

import SwiftUI
import UIKit
import UniformTypeIdentifiers

/**
 The box you type messages in. SwiftUI's own only pastes text, and hides Paste
 when you've copied a picture.
 */
struct MessageBox: UIViewRepresentable {
    static let inset = UIEdgeInsets(top: 9, left: 14, bottom: 9, right: 14)
    private static let lines: CGFloat = 6

    @Binding var text: String
    var label: String
    /** Goes up each time the keyboard should open. */
    var focusRequests: Int
    @Binding var focused: Bool
    /** Gets copied pictures and videos. Without it, only text can be pasted. */
    var paste: (([NSItemProvider]) -> Void)?

    final class Box: UITextView {
        var pasteMedia: (([NSItemProvider]) -> Void)?

        private static let video = [UTType.movie, .mpeg4Movie, .quickTimeMovie].map(\.identifier)

        private var hasMedia: Bool {
            let board = UIPasteboard.general
            return pasteMedia != nil && (board.hasImages || board.contains(pasteboardTypes: Self.video))
        }

        override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
            if action == #selector(paste(_:)), hasMedia { return true }
            return super.canPerformAction(action, withSender: sender)
        }

        override func paste(_ sender: Any?) {
            guard let pasteMedia, hasMedia else { return super.paste(sender) }
            let media = UIPasteboard.general.itemProviders.filter(Pasted.canLoad)
            if media.isEmpty { super.paste(sender) } else { pasteMedia(media) }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            // A new line scrolls before the box has grown to fit it.
            if contentSize.height <= bounds.height + 1, contentOffset.y != 0 { contentOffset.y = 0 }
        }
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: MessageBox
        var focusRequests: Int

        init(_ parent: MessageBox) {
            self.parent = parent
            focusRequests = parent.focusRequests
        }

        func textViewDidChange(_ view: UITextView) { parent.text = view.text }
        func textViewDidBeginEditing(_ view: UITextView) { parent.focused = true }
        func textViewDidEndEditing(_ view: UITextView) { parent.focused = false }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> Box {
        let box = Box()
        box.delegate = context.coordinator
        box.backgroundColor = .clear
        box.font = .bro(.body)
        box.textColor = UIColor(Color.ink)
        box.textContainerInset = Self.inset
        box.textContainer.lineFragmentPadding = 0
        box.text = text
        box.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return box
    }

    func updateUIView(_ box: Box, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        box.pasteMedia = paste
        box.accessibilityLabel = label
        if box.text != text { box.text = text }
        guard coordinator.focusRequests != focusRequests else { return }
        coordinator.focusRequests = focusRequests
        // Once this update is over, as opening the keyboard starts another.
        DispatchQueue.main.async { box.becomeFirstResponder() }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView box: Box, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, width.isFinite else { return nil }
        let line = (box.font ?? .bro(.body)).lineHeight
        let edges = Self.inset.top + Self.inset.bottom
        let needed = box.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        return CGSize(width: width, height: ceil(min(max(needed, line + edges), line * Self.lines + edges)))
    }
}

/** Copied pictures and videos. */
enum Pasted {
    /** Best first. Anything else that's a picture becomes a JPEG. */
    private static let types: [UTType] = [.gif, .webP, .png, .jpeg, .heic, .mpeg4Movie, .quickTimeMovie]

    static func canLoad(_ item: NSItemProvider) -> Bool {
        item.canLoadObject(ofClass: UIImage.self) || type(of: item) != nil
    }

    private static func type(of item: NSItemProvider) -> UTType? { types.first { item.registeredTypeIdentifiers.contains($0.identifier) } }

    static func load(_ item: NSItemProvider) async throws -> URL {
        let base = item.suggestedName.map { ($0 as NSString).deletingPathExtension } ?? "image"
        guard let type = type(of: item) else {
            let image: UIImage = try await withCheckedThrowingContinuation { done in
                _ = item.loadObject(ofClass: UIImage.self) { image, error in
                    if let image = image as? UIImage { done.resume(returning: image) } else { done.resume(throwing: error ?? unreadable) }
                }
            }
            return try Files.save(image, as: "\(base).jpg")
        }
        return try await withCheckedThrowingContinuation { done in
            _ = item.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
                // The file is gone once this returns.
                done.resume(with: Result {
                    guard let url else { throw error ?? unreadable }
                    let mine = try Files.temporary("\(base).\(type.preferredFilenameExtension ?? url.pathExtension)")
                    try FileManager.default.copyItem(at: url, to: mine)
                    return mine
                })
            }
        }
    }

    private static let unreadable: Error = ApiError(status: 0, message: "Couldn't read what you copied")
}

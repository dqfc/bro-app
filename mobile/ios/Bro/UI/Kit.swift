import SwiftUI
import UIKit

/** Night is the dark theme with black behind everything. iOS only knows about dark, so views watch this instead. */
@Observable
final class Look: @unchecked Sendable {
    static let shared = Look()
    fileprivate(set) var night = Local.load("prefs", Prefs()).theme == "night"
    func use(_ theme: String) { if night != (theme == "night") { night.toggle() } }

    static func style(_ theme: String) -> UIUserInterfaceStyle { theme == "dark" || theme == "night" ? .dark : theme == "light" ? .light : .unspecified }
}

/** Lists and forms in sheets have a grey of their own. */
private struct NightPage: ViewModifier {
    func body(content: Content) -> some View {
        content
            .scrollContentBackground(Look.shared.night ? .hidden : .automatic)
            .background(Look.shared.night ? Color.page : Color.clear)
    }
}

extension View {
    func nightPage() -> some View { modifier(NightPage()) }
}

extension Color {
    private static func pair(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
    }
    // The website's colours.
    private static let pages = (pair(0xffffff, 0x1f2124), pair(0x000000, 0x000000))
    private static let sides = (pair(0xf3f4f5, 0x191a1d), pair(0x0a0b0c, 0x0a0b0c))
    private static let rails = (pair(0xe6e8ea, 0x131416), pair(0x000000, 0x000000))
    private static let fields = (pair(0xeceef0, 0x2b2d32), pair(0x18191c, 0x18191c))
    private static func pick(_ colors: (Color, Color)) -> Color { Look.shared.night ? colors.1 : colors.0 }
    static var page: Color { pick(pages) }
    static var side: Color { pick(sides) }
    static var rail: Color { pick(rails) }
    static var field: Color { pick(fields) }
    static let ink = pair(0x1b1d20, 0xe9eaec)
    static let soft = pair(0x5c6168, 0xa4a7ad)
    static let accentText = pair(0x0b7a3b, 0x4fdc85)
    static let dangerText = pair(0xb9252a, 0xff8b8e)
    static let go = Color(uiColor: UIColor(hex: 0x25d366))
    static let goInk = Color(uiColor: UIColor(hex: 0x06210f))
    static let danger = Color(uiColor: UIColor(hex: 0xe5484d))

    init?(css: String?) {
        guard let css, css.hasPrefix("#"), css.count == 7, let value = UInt32(css.dropFirst(), radix: 16) else { return nil }
        self.init(uiColor: UIColor(hex: value))
    }
}

extension UIColor {
    convenience init(hex: UInt32) {
        self.init(red: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
    }
}

// MARK: - Running things

/** Runs an action, tracking progress and showing any error. */
@MainActor
@Observable
final class Action {
    var busy = false
    var error: String?

    func run(_ work: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        error = nil
        Task { @MainActor in
            do {
                try await work()
            } catch is CancellationError {
            } catch {
                self.error = errorText(error)
            }
            busy = false
        }
    }
}

struct ErrorText: View {
    var text: String?
    init(_ text: String?) { self.text = text }
    var body: some View {
        if let text { Text(text).font(.bro(.subheadline)).foregroundStyle(Color.dangerText) }
    }
}

/** A button that asks first. */
struct ConfirmButton<Label: View>: View {
    var title: String
    var message: String
    var action: String
    var run: @MainActor () async throws -> Void
    @ViewBuilder var label: () -> Label
    @State private var asking = false

    var body: some View {
        Button(role: .destructive) { asking = true } label: { label() }
            .alert(title, isPresented: $asking) {
                Button(action, role: .destructive) { attempt(run) }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(message)
            }
    }
}

struct BigButton: View {
    var title: String
    var busy = false
    var run: () -> Void

    var body: some View {
        Button(action: run) {
            HStack(spacing: 8) {
                if busy { ProgressView().tint(Color.goInk) }
                Text(title).font(.bro(.body, .semibold))
            }
            .frame(maxWidth: .infinity)
            .frame(height: 48)
            .background(Color.go, in: RoundedRectangle(cornerRadius: 12))
            .foregroundStyle(Color.goInk)
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }
}

struct Empty<Extra: View>: View {
    var icon: String
    var title: String
    var text: String
    var extra: Extra

    init(icon: String, title: String, text: String, @ViewBuilder extra: () -> Extra) {
        self.icon = icon
        self.title = title
        self.text = text
        self.extra = extra()
    }

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: icon).font(.bro(size: 34)).foregroundStyle(Color.soft)
            Text(title).font(.bro(.title3, .bold))
            Text(text).foregroundStyle(Color.soft).multilineTextAlignment(.center)
            extra
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.page)
    }
}

extension Empty where Extra == EmptyView {
    init(icon: String, title: String, text: String) {
        self.init(icon: icon, title: title, text: text) { EmptyView() }
    }
}

func copy(_ text: String, _ what: String) {
    UIPasteboard.general.string = text
    Task { @MainActor in Store.shared.say(what) }
}

// MARK: - Pictures

/** Loads and keeps pictures. Animated GIFs keep moving. */
@MainActor
final class ImageLoader {
    static let shared = ImageLoader()
    private let cache = NSCache<NSString, UIImage>()
    private var running: [String: Task<UIImage?, Never>] = [:]
    private init() { cache.totalCostLimit = 150 * 1024 * 1024 }

    /** The ticket changes each time we connect, but the picture doesn't. */
    private func key(_ url: URL) -> String { url.absoluteString.components(separatedBy: "?t=").first ?? url.absoluteString }

    func ready(_ url: URL) -> UIImage? { cache.object(forKey: key(url) as NSString) }

    func load(_ url: URL) async -> UIImage? {
        let key = key(url)
        if let known = cache.object(forKey: key as NSString) { return known }
        if let task = running[key] { return await task.value }
        let task = Task.detached(priority: .userInitiated) { () -> UIImage? in
            guard let (data, response) = try? await URLSession.shared.data(from: url),
                  (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
            return ImageLoader.decode(data)
        }
        running[key] = task
        let image = await task.value
        running[key] = nil
        if let image {
            let pixels = Int(image.size.width * image.scale * image.size.height * image.scale)
            cache.setObject(image, forKey: key as NSString, cost: pixels * 4 * max(1, image.images?.count ?? 1))
        }
        return image
    }

    nonisolated private static func decode(_ data: Data) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let count = CGImageSourceGetCount(source)
        // Bounded, so a huge animation can't use up the phone's memory.
        let limit: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: count > 1 ? 480 : 2400,
        ]
        guard count > 1, count <= 400 else {
            return CGImageSourceCreateThumbnailAtIndex(source, 0, limit as CFDictionary).map { UIImage(cgImage: $0) }
        }
        var frames: [UIImage] = []
        var length = 0.0
        for i in 0..<count {
            guard let frame = CGImageSourceCreateThumbnailAtIndex(source, i, limit as CFDictionary) else { continue }
            frames.append(UIImage(cgImage: frame))
            let info = CGImageSourceCopyPropertiesAtIndex(source, i, nil) as? [CFString: Any]
            let gif = info?[kCGImagePropertyGIFDictionary] as? [CFString: Any]
            let webp = info?[kCGImagePropertyWebPDictionary] as? [CFString: Any]
            let delay = gif?[kCGImagePropertyGIFUnclampedDelayTime] as? Double ?? webp?[kCGImagePropertyWebPUnclampedDelayTime] as? Double ?? 0.1
            length += delay < 0.02 ? 0.1 : delay
        }
        return UIImage.animatedImage(with: frames, duration: length)
    }
}

/** UIKit draws this, because SwiftUI's own images don't animate. */
private struct Animated: UIViewRepresentable {
    var image: UIImage
    var fill: Bool

    func makeUIView(context: Context) -> UIImageView {
        let view = UIImageView()
        view.clipsToBounds = true
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentCompressionResistancePriority(.defaultLow, for: .vertical)
        view.setContentHuggingPriority(.defaultLow, for: .horizontal)
        view.setContentHuggingPriority(.defaultLow, for: .vertical)
        return view
    }

    func updateUIView(_ view: UIImageView, context: Context) {
        view.contentMode = fill ? .scaleAspectFill : .scaleAspectFit
        if view.image !== image { view.image = image }
    }
}

struct RemoteImage<Fallback: View>: View {
    var url: URL?
    var fill = true
    @ViewBuilder var fallback: (_ failed: Bool) -> Fallback
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        ZStack {
            if let shown = image ?? url.flatMap({ ImageLoader.shared.ready($0) }) {
                if shown.images != nil {
                    Animated(image: shown, fill: fill)
                } else {
                    Image(uiImage: shown).resizable().aspectRatio(contentMode: fill ? .fill : .fit)
                }
            } else {
                fallback(failed || url == nil)
            }
        }
        .task(id: url) {
            guard let url else { return }
            failed = false
            let got = await ImageLoader.shared.load(url)
            if Task.isCancelled { return }
            image = got
            failed = got == nil
        }
    }
}

/** Someone's picture, or their initials on a colour that's always theirs. */
struct Picture: View {
    var id: String
    var name: String
    var url: String?
    var size: CGFloat
    var round = false

    private var hue: Double { Self.hue(id) }

    static func hue(_ id: String) -> Double {
        let hues: [Double] = [32, 352, 268, 214, 176, 142, 20, 300]
        var h: UInt32 = 0
        for c in id.utf16 { h = h &* 31 &+ UInt32(c) }
        return hues[Int(h % 8)]
    }

    private var initials: String { Self.initials(name) }

    static func initials(_ name: String) -> String {
        name.split(separator: " ").prefix(2).compactMap { $0.first.map(String.init) }.joined().uppercased()
    }

    var body: some View {
        RemoteImage(url: Store.shared.media(url)) { _ in
            ZStack {
                Color(hue: hue / 360, saturation: 0.55, brightness: 0.62)
                Text(initials).font(.bro(size: size * 0.38, .bold)).foregroundStyle(.white)
            }
        }
        .frame(width: size, height: size)
        .clipShape(round ? AnyShape(Circle()) : AnyShape(RoundedRectangle(cornerRadius: size * 0.36, style: .continuous)))
    }
}

/** A group's picture, or the first other person's if it has none. */
struct DmPicture: View {
    var channel: Channel
    var size: CGFloat = 40
    var presence = false

    var body: some View {
        let others = Store.shared.others(channel)
        if let icon = channel.iconUrl {
            Picture(id: channel.id, name: Store.shared.title(channel), url: icon, size: size).accessibilityHidden(true)
        } else {
            Avatar(user: others.first.flatMap { Store.shared.users[$0] }, size: size, presence: presence && !channel.isGroup)
        }
    }
}

struct Avatar: View {
    var user: User?
    var size: CGFloat = 40
    var presence = false

    var body: some View {
        Picture(id: user?.id ?? "?", name: user?.displayName ?? "?", url: user?.avatarUrl, size: size)
            .overlay(alignment: .bottomTrailing) {
                if presence, let user {
                    StatusDot(status: Store.shared.status(user.id), size: size > 60 ? 19 : 11).offset(x: 3, y: 3)
                }
            }
            .accessibilityHidden(true)
    }
}

/** Headphones, crossed out when you're deafened. iOS 17 has no symbol for that, so this draws the line itself. */
struct Headphones: View {
    var off = false

    var body: some View {
        Image(systemName: "headphones")
            .overlay { if off { line(5).blendMode(.destinationOut) } }
            .compositingGroup()
            .overlay { if off { line(2) } }
    }

    private func line(_ width: CGFloat) -> some View {
        GeometryReader { space in
            Capsule()
                .frame(width: width * space.size.height / 18, height: space.size.height * 1.3)
                .rotationEffect(.degrees(-45))
                .position(x: space.size.width / 2, y: space.size.height / 2)
        }
    }
}

struct StatusDot: View {
    var status: Presence
    var size: CGFloat = 11
    private var color: Color {
        switch status {
        case .online: return .go
        case .idle: return .orange
        case .dnd: return .danger
        case .bro: return Color(red: 0.61, green: 0.32, blue: 0.88)
        case .offline: return .gray
        }
    }
    var body: some View {
        Circle()
            .fill(color)
            .frame(width: size, height: size)
            .overlay { if status == .dnd { Capsule().fill(.white).frame(width: size * 0.56, height: size * 0.2) } }
            .padding(size > 11 ? 4 : 2.5)
            .background(Color.page, in: Circle())
            .accessibilityLabel(status.label)
    }
}

struct Badge: View {
    var count: Int
    var body: some View {
        if count > 0 {
            Text(count > 99 ? "99+" : "\(count)")
                .font(.bro(.caption2, .bold))
                .foregroundStyle(.white)
                .padding(.horizontal, 6)
                .frame(minWidth: 19, minHeight: 19)
                .background(Color.danger, in: Capsule())
        }
    }
}

struct Tag: View {
    var text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text)
            .font(.bro(.caption2, .bold))
            .foregroundStyle(Color.goInk)
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .background(Color.go, in: RoundedRectangle(cornerRadius: 4))
    }
}

/** One person in a list. */
struct PersonRow<Trailing: View>: View {
    var user: User
    var note: String?
    var presence = true
    @ViewBuilder var trailing: () -> Trailing

    var body: some View {
        HStack(spacing: 12) {
            Avatar(user: user, size: 38, presence: presence)
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    Text(user.displayName).font(.bro(.body, .medium)).foregroundStyle(Color.ink).lineLimit(1)
                    if user.isBot { Tag("Bot") }
                }
                if let note, !note.isEmpty { Text(note).font(.bro(.footnote)).foregroundStyle(Color.soft).lineLimit(1) }
            }
            Spacer(minLength: 4)
            trailing()
        }
        .contentShape(Rectangle())
    }
}

struct ShareSheet: UIViewControllerRepresentable {
    var url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: [url], applicationActivities: nil) }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

struct SharedFile: Identifiable {
    var url: URL
    var id: URL { url }
}

struct CameraPicker: UIViewControllerRepresentable {
    var done: (UIImage?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(done) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (UIImage?) -> Void
        init(_ done: @escaping (UIImage?) -> Void) { self.done = done }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            done(info[.originalImage] as? UIImage)
        }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}

import SwiftUI

extension Store {
    /** The open server's emoji win if two servers share a name. */
    var serversHereFirst: [Server] { servers.filter { $0.id == serverId } + servers.filter { $0.id != serverId } }

    /** Finds a server's own emoji. Takes the name with or without its colons. */
    func emoji(_ text: String) -> CustomEmoji? {
        let name = text.trimmingCharacters(in: CharacterSet(charactersIn: ":")).lowercased()
        for server in serversHereFirst {
            if let found = server.emojis?.first(where: { $0.name == name }) { return found }
        }
        return emojis.first { $0.name == name }
    }

    /** Emoji from servers you aren't in, which you can still use. */
    var otherEmojis: [CustomEmoji] {
        var seen = Set(servers.flatMap { ($0.emojis ?? []).map(\.name) })
        return emojis.filter { seen.insert($0.name).inserted }
    }
}

/** An ordinary emoji, or a server's own one written as :name:. */
struct EmojiView: View {
    var emoji: String
    var size: CGFloat

    var body: some View {
        if emoji.hasPrefix(":"), let custom = Store.shared.emoji(emoji) {
            RemoteImage(url: Store.shared.media(custom.url), fill: false) { _ in Color.clear }
                .frame(width: size * 1.15, height: size * 1.15)
                .accessibilityLabel(custom.name)
        } else {
            Text(emoji).font(.bro(size: size)).lineLimit(1)
        }
    }
}

/** Plain text, such as a status, with any custom emoji drawn in. */
struct EmojiText: View {
    var text: String
    var size: CGFloat = 20

    init(_ text: String, size: CGFloat = 20) {
        self.text = text
        self.size = size
    }

    var body: some View {
        var out = Text(verbatim: "")
        var rest = Substring(text)
        while let match = rest.firstMatch(of: /:([A-Za-z0-9_]{2,32}):/) {
            out = out + Text(verbatim: String(rest[..<match.range.lowerBound]))
            if let custom = Store.shared.emoji(String(match.output.1)), let image = EmojiImages.shared.image(custom, size) {
                out = out + Text(Image(uiImage: image)).baselineOffset(-size * 0.2)
            } else {
                out = out + Text(verbatim: String(match.output.0))
            }
            rest = rest[match.range.upperBound...]
        }
        return out + Text(verbatim: String(rest))
    }
}

/** Custom emoji at the right size to sit in a line of text. */
@MainActor
@Observable
final class EmojiImages {
    static let shared = EmojiImages()
    private var ready: [String: UIImage] = [:]
    @ObservationIgnored private var loading: Set<String> = []

    func image(_ emoji: CustomEmoji, _ side: CGFloat) -> UIImage? {
        let key = "\(emoji.id)-\(Int(side))"
        if let known = ready[key] { return known }
        guard let url = Store.shared.media(emoji.url), loading.insert(key).inserted else { return nil }
        Task {
            if let image = await ImageLoader.shared.load(url) { ready[key] = Self.fit(image.images?.first ?? image, side) }
            loading.remove(key)
        }
        return nil
    }

    private static func fit(_ image: UIImage, _ side: CGFloat) -> UIImage {
        let scale = min(side / max(image.size.width, 1), side / max(image.size.height, 1))
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { _ in
            image.draw(in: CGRect(x: (side - size.width) / 2, y: (side - size.height) / 2, width: size.width, height: size.height))
        }
    }
}

struct EmojiPicker: View {
    var title: String
    var pick: (String) -> Void
    @State private var query = ""
    @State private var tone = Local.load("tone", "")

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                if query.isEmpty {
                    tones
                    grid("Recent", Emoji.recent)
                    ForEach(Store.shared.serversHereFirst.filter { $0.emojis?.isEmpty == false }) { server in
                        grid(server.name, (server.emojis ?? []).map { ":\($0.name):" })
                    }
                    let others = Store.shared.otherEmojis
                    if !others.isEmpty { grid("Other servers", others.map { ":\($0.name):" }) }
                    ForEach(Emoji.grids[tone] ?? []) { grid($0.name, $0.emoji) }
                } else {
                    grid(nil, Emoji.search(query))
                }
            }
            .padding(14)
        }
        .searchable(text: $query, prompt: "Search emoji")
        .titled(title)
        .presentationDetents([.medium, .large])
    }

    private var tones: some View {
        HStack(spacing: 4) {
            ForEach(Emoji.tones, id: \.self) { each in
                Button {
                    tone = each
                    Local.save("tone", each)
                } label: {
                    EmojiView(emoji: Emoji.wave(each), size: 24)
                        .frame(maxWidth: .infinity, minHeight: 40)
                        .background(each == tone ? Color.go.opacity(0.22) : .clear, in: RoundedRectangle(cornerRadius: 9))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(each.isEmpty ? "No skin tone" : "Skin tone \(each)")
                .accessibilityAddTraits(each == tone ? .isSelected : [])
            }
        }
    }

    @ViewBuilder private func grid(_ title: String?, _ list: [String]) -> some View {
        if let title { Text(title).font(.bro(.footnote, .semibold)).foregroundStyle(Color.soft) }
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 46))], spacing: 6) {
            ForEach(list, id: \.self) { emoji in
                Button {
                    Emoji.used(emoji)
                    Store.shared.sheet = nil
                    pick(emoji)
                } label: { EmojiView(emoji: emoji, size: 30).frame(width: 46, height: 46).contentShape(Rectangle()) }
                    .buttonStyle(.plain)
            }
        }
    }
}

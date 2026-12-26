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
        return nil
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
            Text(emoji).font(.system(size: size)).lineLimit(1)
        }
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

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                if query.isEmpty {
                    grid("Recent", Emoji.recent)
                    ForEach(Store.shared.serversHereFirst.filter { $0.emojis?.isEmpty == false }) { server in
                        grid(server.name, (server.emojis ?? []).map { ":\($0.name):" })
                    }
                    ForEach(Emoji.groups) { group in grid(group.name, group.emoji.compactMap(\.first)) }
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

    @ViewBuilder private func grid(_ title: String?, _ list: [String]) -> some View {
        if let title { Text(title).font(.footnote.weight(.semibold)).foregroundStyle(Color.soft) }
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

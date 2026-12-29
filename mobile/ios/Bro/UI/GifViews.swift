import AVFoundation
import SwiftUI

struct GifPicker: View {
    var channelId: String
    @State private var store = Store.shared
    @State private var favorites = false
    @State private var query = ""
    @State private var asked = ""
    @State private var found: [FoundGif] = []
    @State private var page = 1
    @State private var more = false
    @State private var busy = true
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Picker("GIFs", selection: $favorites) {
                    Text(asked.isEmpty ? "Trending" : "Results").tag(false)
                    Text("Favorites").tag(true)
                }
                .pickerStyle(.segmented)
                if favorites { saved } else { results }
            }
            .padding(14)
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search KLIPY")
        .titled("GIFs")
        .presentationDetents([.medium, .large])
        .onChange(of: query) { favorites = false }
        .task(id: query) {
            // Waits for a pause in the typing.
            let next = query.trimmingCharacters(in: .whitespacesAndNewlines)
            if !found.isEmpty || !next.isEmpty {
                do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
                if next == asked && !found.isEmpty { return }
            }
            asked = next
            found = []
            await load(1)
        }
    }

    @ViewBuilder private var results: some View {
        GifColumns(items: found.map { GifItem(gif: $0.favorite, title: $0.title, found: $0) }, last: { Task { await loadMore() } }, pick: pick)
        if let error {
            ErrorText(error)
        } else if busy {
            ProgressView().frame(maxWidth: .infinity)
        } else if found.isEmpty {
            Text("No GIFs found").foregroundStyle(Color.soft)
        }
    }

    @ViewBuilder private var saved: some View {
        let klipy = store.gifs.filter { Klipy.owns($0.url) }
        let others = store.gifs.filter { !Klipy.owns($0.url) }
        let both = !klipy.isEmpty && !others.isEmpty
        if store.gifs.isEmpty {
            Text("No favorites yet. Press the star on any GIF to keep it here.").foregroundStyle(Color.soft)
        }
        if both { heading("From KLIPY") }
        GifColumns(items: klipy.map { GifItem(gif: $0) }, pick: pick)
        if both { heading("Other GIFs") }
        GifColumns(items: others.map { GifItem(gif: $0) }, pick: pick)
    }

    private func heading(_ text: String) -> some View {
        Text(text).font(.bro(.footnote, .semibold)).foregroundStyle(Color.soft)
    }

    private func loadMore() async {
        guard more, !busy else { return }
        await load(page + 1)
    }

    private func load(_ next: Int) async {
        let wanted = asked
        busy = true
        error = nil
        do {
            let got = try await Klipy.find(wanted, page: next)
            guard wanted == asked else { return }
            found += got.gifs.filter { gif in !found.contains { $0.slug == gif.slug } }
            more = got.more
            page = next
        } catch is CancellationError {
            return
        } catch {
            guard wanted == asked else { return }
            more = false
            self.error = errorText(error)
        }
        busy = false
    }

    /** GIFs go straight away, leaving whatever's in the box for later. */
    private func pick(_ item: GifItem) {
        if let gif = item.found { Klipy.shared(gif, query: asked) }
        store.sheet = nil
        store.sendMessage(channelId, item.gif.url, [], replyTo: store.replyingTo[channelId]?.id)
        store.replyingTo[channelId] = nil
    }
}

private struct GifItem: Identifiable {
    var gif: FavoriteGif
    var title = "GIF"
    var found: FoundGif?
    var id: String { gif.url }

    /** Width over height, within reason. */
    var shape: CGFloat {
        guard let w = gif.width, let h = gif.height, w > 0, h > 0 else { return 4 / 3 }
        return min(2.5, max(0.4, CGFloat(w) / CGFloat(h)))
    }
}

/** Two columns, each GIF going under the shorter one. */
private struct GifColumns: View {
    var items: [GifItem]
    var last: () -> Void = {}
    var pick: (GifItem) -> Void

    private var columns: [[GifItem]] {
        var out: [[GifItem]] = [[], []]
        var heights: [CGFloat] = [0, 0]
        for item in items {
            let i = heights[0] <= heights[1] ? 0 : 1
            out[i].append(item)
            heights[i] += 1 / item.shape
        }
        return out
    }

    var body: some View {
        let columns = columns
        HStack(alignment: .top, spacing: 8) {
            ForEach(0..<2, id: \.self) { i in
                LazyVStack(spacing: 8) {
                    ForEach(columns[i]) { item in
                        cell(item).onAppear { if item.id == columns[i].last?.id { last() } }
                    }
                }
            }
        }
    }

    private func cell(_ item: GifItem) -> some View {
        Button { pick(item) } label: {
            Color.field
                .aspectRatio(item.shape, contentMode: .fit)
                .overlay { GifPicture(video: item.gif.videoUrl, url: Store.shared.showable(item.gif.previewUrl ?? item.gif.url)) { _ in Color.clear } }
                .clipShape(RoundedRectangle(cornerRadius: 10))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Send \(item.title)")
        .overlay(alignment: .topTrailing) { FavoriteButton(gif: item.gif) }
    }
}

struct FavoriteButton: View {
    var gif: FavoriteGif
    @State private var store = Store.shared

    var body: some View {
        let on = store.isFavorite(gif)
        Button { store.favorite(gif, !on) } label: {
            Image(systemName: on ? "star.fill" : "star")
                .font(.bro(.footnote, .semibold))
                .foregroundStyle(on ? Color.yellow : .white)
                .frame(width: 30, height: 30)
                .background(.black.opacity(0.55), in: Circle())
                .padding(5)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(on ? "Remove from favorites" : "Add to favorites")
    }
}

/** What a message says, and any pictures and videos it links to. If it's only one of their links, the link itself is hidden. */
struct MessageText: View {
    var text: String
    var message: Message?
    var held: (() -> Void)?
    @State private var broken: Set<String> = []

    var body: some View {
        let more = (message?.previews ?? []).filter(\.isPicture).map { found in
            let video = found.videoUrl != nil
            return LinkedImage(link: found.url ?? "", url: found.url ?? "", name: video ? "Video.mp4" : "Picture", type: video ? "video/mp4" : "image/webp")
        }
        let shown = (images(in: text) + more)
            .filter { !broken.contains($0.link) }
        let alone = shown.count == 1 && shown[0].link == text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty && !alone { MarkdownText(text: text, held: held) }
        ForEach(shown) { image in
            LinkedPicture(image: image, message: message) { broken.insert(image.link) }
        }
    }
}

/** A picture or video from a link, in its own shape. */
struct LinkedPicture: View {
    /** How big linked pictures turned out to be, for the next time they're shown. */
    @MainActor static var sizes: [String: CGSize] = [:]

    var image: LinkedImage
    var message: Message?
    var failed: () -> Void
    @State private var looked: GifMedia?
    @State private var size: CGSize?

    var body: some View {
        let media = looked ?? image.klipy.flatMap { Klipy.ready($0) }
        let size = size ?? Self.sizes[image.link]
        if media?.width != nil || size != nil {
            AttachmentView(
                attachment: image.attachment(media, width: size.map { Int($0.width) }, height: size.map { Int($0.height) }),
                message: message
            )
        } else {
            RoundedRectangle(cornerRadius: 10).fill(Color.field).frame(width: 260, height: 180)
                .task(id: image.link) { await load() }
        }
    }

    private func load() async {
        var url = Store.shared.media(image.url)
        if let page = image.klipy {
            do {
                let found = try await Klipy.lookUp(page)
                looked = found
                if found.width != nil { return }
                url = URL(string: found.src)
            } catch is CancellationError {
                return
            } catch {
                return failed()
            }
        }
        guard let url else { return failed() }
        if image.type.hasPrefix("video/") {
            // iPhones can't play every kind, and then the link is better.
            guard let shape = await videoSize(url) else {
                if !Task.isCancelled { failed() }
                return
            }
            Self.sizes[image.link] = shape
            size = shape
            return
        }
        let got = await ImageLoader.shared.load(url)
        if Task.isCancelled { return }
        guard let got, got.size.width >= 1, got.size.height >= 1 else { return failed() }
        Self.sizes[image.link] = got.size
        size = got.size
    }
}

/** How big a video looks, or nothing if it can't be played here. */
private func videoSize(_ url: URL) async -> CGSize? {
    let asset = AVURLAsset(url: url)
    guard let playable = try? await asset.load(.isPlayable), playable,
          let track = try? await asset.loadTracks(withMediaType: .video).first,
          let (size, turn) = try? await track.load(.naturalSize, .preferredTransform) else { return nil }
    let turned = CGRect(origin: .zero, size: size).applying(turn)
    return turned.width >= 1 && turned.height >= 1 ? turned.size : nil
}

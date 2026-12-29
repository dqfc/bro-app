import AVKit
import SwiftUI

struct MarkdownText: View {
    var text: String
    var small = false
    /** Links keep long presses to themselves, so this listens for them too. */
    var held: (() -> Void)?
    @State private var shown = false
    @State private var heldAt = Date.distantPast

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            ForEach(Array(Markdown.blocks(text).enumerated()), id: \.offset) { _, block in view(block) }
        }
        .tint(.accentText)
        .environment(\.openURL, OpenURLAction { url in
            // Letting go after a long press shouldn't open the link.
            if Date.now.timeIntervalSince(heldAt) < 1.5 { return .handled }
            guard url.scheme == "bro" else {
                guard let code = invites(in: url.absoluteString).first else { return .systemAction }
                Store.shared.sheet = .join(code)
                return .handled
            }
            if url.host == "spoiler" { shown = true }
            if url.host == "user" { Store.shared.sheet = .profile(url.lastPathComponent) }
            return .handled
        })
        .simultaneousGesture(
            LongPressGesture(minimumDuration: 0.35).onEnded { _ in
                heldAt = .now
                held?()
            },
            including: held == nil ? .subviews : .all
        )
    }

    @ViewBuilder private func view(_ block: Markdown.Block) -> some View {
        let style: UIFont.TextStyle = small ? .subheadline : .body
        switch block {
        case .jumbo(let emoji): Text(emoji).font(.bro(size: 40))
        case .text(let parts): rich(styled(parts), size: isOnlyEmoji(parts) ? 48 : small ? 19 : 22, style)
        case .small(let parts): rich(styled(parts), size: 16, .footnote).foregroundStyle(Color.soft)
        case .heading(let level, let parts): rich(styled(parts), level == 1 ? .title2 : level == 2 ? .title3 : .headline, level < 3 ? .bold : .semibold)
        case .quote(let parts):
            rich(styled(parts), style)
                .padding(.leading, 12)
                .overlay(alignment: .leading) { Capsule().fill(Color.soft.opacity(0.5)).frame(width: 3) }
        case .code(let code):
            ScrollView(.horizontal) { Text(code).font(Font(UIFont.bro(.footnote, mono: true))).textSelection(.enabled).padding(10) }
                .background(Color.field, in: RoundedRectangle(cornerRadius: 8))
        case .list(let ordered, let start, let items):
            VStack(alignment: .leading, spacing: 2) {
                ForEach(Array(items.enumerated()), id: \.offset) { i, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(ordered ? "\(start + i)." : "•").foregroundStyle(Color.soft)
                        rich(styled(item), style)
                    }
                    .font(.bro(style))
                }
            }
        }
    }

    /** Marks where a custom emoji goes, one character for each. */
    private enum EmojiKey: AttributedStringKey {
        typealias Value = String
        static let name = "bro.emoji"
    }

    private func custom(_ key: String) -> CustomEmoji? {
        let parts = key.split(separator: ":")
        guard parts.count == 2 else { return Store.shared.emoji(key) }
        return CustomEmoji(id: "discord-\(parts[1])", name: String(parts[0]), url: "https://cdn.discordapp.com/emojis/\(parts[1]).webp?size=96")
    }

    private func isOnlyEmoji(_ parts: [Markdown.Inline]) -> Bool {
        parts.count <= 20 && parts.allSatisfy { part in
            switch part {
            case .emoji(let name): return Store.shared.emoji(name) != nil
            case .text(let s): return s.allSatisfy(\.isWhitespace)
            default: return false
            }
        }
    }

    /** Text with its custom emoji drawn in, or their names while they load. */
    private func rich(_ source: AttributedString, size: CGFloat = 22, _ style: UIFont.TextStyle, _ weight: UIFont.Weight = .regular) -> Text {
        var out = Text("")
        for run in source.runs {
            guard let name = run[EmojiKey.self], let custom = self.custom(name) else {
                var piece = AttributedString(source[run.range])
                let intent = run.inlinePresentationIntent ?? []
                piece.inlinePresentationIntent = nil
                let heavy = intent.contains(.stronglyEmphasized) ? max(weight.rawValue, UIFont.Weight.bold.rawValue) : weight.rawValue
                piece.font = Font(UIFont.bro(style, UIFont.Weight(heavy), italic: intent.contains(.emphasized), mono: intent.contains(.code)))
                out = out + Text(piece)
                continue
            }
            // Neighbours that are the same are one run.
            for _ in source[run.range].characters {
                if let image = EmojiImages.shared.image(custom, size) {
                    out = out + Text(Image(uiImage: image)).baselineOffset(-size * 0.2)
                } else {
                    out = out + Text(":\(custom.name):")
                }
            }
        }
        return out
    }

    private func styled(_ parts: [Markdown.Inline]) -> AttributedString {
        parts.reduce(into: AttributedString()) { $0 += styled($1) }
    }

    private func styled(_ part: Markdown.Inline) -> AttributedString {
        switch part {
        case .text(let s): return AttributedString(s)
        case .code(let s):
            var out = AttributedString(s)
            out.inlinePresentationIntent = .code
            out.backgroundColor = .field
            return out
        case .link(let label, let url):
            if let file = Store.shared.ownFile(url) {
                var out = label == [.text(url)] ? AttributedString(file.name) : styled(label)
                out.inlinePresentationIntent = .stronglyEmphasized
                out.foregroundColor = .accentText
                out.backgroundColor = Color.go.opacity(0.14)
                // Opens with your own access, whoever sent the link.
                out.link = Store.shared.media(file.path)
                return out
            }
            var out = styled(label)
            out.link = URL(string: url)
            out.underlineStyle = .single
            return out
        case .bold(let inner): return adding(.stronglyEmphasized, to: inner)
        case .italic(let inner): return adding(.emphasized, to: inner)
        case .strike(let inner):
            var out = styled(inner)
            out.strikethroughStyle = .single
            return out
        case .underline(let inner):
            var out = styled(inner)
            out.underlineStyle = .single
            return out
        case .spoiler(let inner):
            var out = styled(inner)
            if shown {
                out.backgroundColor = .field
            } else {
                // Same colour on both, so there's nothing to read until it's pressed.
                out = AttributedString(String(repeating: "\u{2588}", count: min(24, max(4, out.characters.count))))
                out.foregroundColor = .soft
                out.link = URL(string: "bro://spoiler/show")
            }
            return out
        case .outside(let name, let id):
            var out = AttributedString("\u{FFFC}")
            out[EmojiKey.self] = "\(name):\(id)"
            return out
        case .emoji(let name):
            guard Store.shared.emoji(name) != nil else { return AttributedString(":\(name):") }
            var out = AttributedString("\u{FFFC}")
            out[EmojiKey.self] = name.lowercased()
            return out
        case .mention(let name):
            let lower = name.lowercased()
            let user = Store.shared.users.values.first { $0.username == lower }
            guard user != nil || lower == "everyone" else { return AttributedString("@\(name)") }
            var out = AttributedString("@\(user?.displayName ?? "everyone")")
            out.inlinePresentationIntent = .stronglyEmphasized
            out.foregroundColor = .accentText
            out.backgroundColor = Color.go.opacity(user != nil && user?.id == Store.shared.me?.id ? 0.35 : 0.14)
            if let user { out.link = URL(string: "bro://user/\(user.id)") }
            return out
        }
    }

    private func adding(_ intent: InlinePresentationIntent, to inner: [Markdown.Inline]) -> AttributedString {
        var out = styled(inner)
        for run in out.runs { out[run.range].inlinePresentationIntent = (run.inlinePresentationIntent ?? []).union(intent) }
        return out
    }
}

struct AuthorPicture: View {
    var message: Message
    var size: CGFloat = 40
    var body: some View {
        if let hook = message.webhook {
            Picture(id: hook.name, name: hook.name, url: hook.avatarUrl, size: size)
        } else {
            Avatar(user: Store.shared.users[message.authorId], size: size)
        }
    }
}

struct AuthorName: View {
    var message: Message
    var body: some View {
        let user = Store.shared.users[message.authorId]
        HStack(spacing: 5) {
            Text(message.webhook?.name ?? user?.displayName ?? "Unknown").font(.bro(.body, .semibold)).lineLimit(1)
            if message.webhook != nil { Tag("Webhook") } else if user?.isBot == true { Tag("Bot") }
        }
    }
}

struct MessageRow: View {
    var message: Message
    var channel: Channel
    var head: Bool
    @State private var store = Store.shared

    var body: some View {
        if message.system != nil { event } else { row }
    }

    private static let icons = ["pin": "pin.fill", "add": "person.badge.plus", "name": "pencil", "icon": "photo", "remove": "person.badge.minus", "call": "phone.fill"]

    /** Something that happened, such as someone joining. */
    private var event: some View {
        HStack(spacing: 12) {
            Image(systemName: Self.icons[message.system ?? ""] ?? "arrow.right.circle").foregroundStyle(Color.go).frame(width: 40)
            (Text(store.name(message.authorId)).font(.bro(.subheadline, .semibold)).foregroundStyle(Color.ink) + Text(" \(message.content)  ") + Text(message.date, style: .time).font(.bro(.caption1)))
                .font(.bro(.subheadline))
                .foregroundStyle(Color.soft)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 6)
        .contentShape(Rectangle())
        .onTapGesture {
            if message.system == "pin" { if let pinned = message.replyTo { store.jumpTo = pinned.id } } else { store.sheet = .profile(message.authorId) }
        }
        .onLongPressGesture(minimumDuration: 0.35, perform: options)
    }

    private func options() {
        // Text and the row around it can both notice the same press.
        guard store.sheet == nil else { return }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        store.sheet = .message(message)
    }

    private var row: some View {
        let pinged = store.me.map { message.mentions.contains($0.id) } ?? false
        return VStack(alignment: .leading, spacing: 3) {
            if message.replyTo != nil || message.replyDeleted { reply }
            HStack(alignment: .top, spacing: 12) {
                Group {
                    if head {
                        Button { if message.webhook == nil { store.sheet = .profile(message.authorId) } } label: { AuthorPicture(message: message) }
                            .buttonStyle(.plain)
                    } else {
                        Color.clear.frame(height: 1)
                    }
                }
                .frame(width: 40)
                VStack(alignment: .leading, spacing: 4) {
                    if head { header }
                    if let from = message.forwarded {
                        Label("Forwarded from \(from.authorId.flatMap { store.users[$0]?.displayName } ?? from.name)", systemImage: "arrowshape.turn.up.right.fill")
                            .font(.bro(.caption1))
                            .foregroundStyle(Color.soft)
                    }
                    if !message.content.isEmpty { MessageText(text: message.content, message: message, held: message.content.contains("://") || message.content.contains("@") ? options : nil) }
                    if message.editedAt != nil { Text("edited").font(.bro(.caption2)).foregroundStyle(Color.soft) }
                    ForEach(invites(in: message.content), id: \.self) { InviteCard(code: $0) }
                    ForEach(message.attachments) { AttachmentView(attachment: $0, message: message) }
                    ForEach(Array((message.embeds + (message.previews ?? []).filter { !$0.isPicture }).enumerated()), id: \.offset) { _, embed in EmbedCard(embed: embed, message: message) }
                    if !message.reactions.isEmpty { reactions }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, head ? 10 : 2)
        .padding(.bottom, 2)
        .modifier(SwipeToReply(message: message))
        .background(pinged ? Color.go.opacity(0.12) : .clear)
        .contentShape(Rectangle())
        // The empty tap keeps the long press from holding up scrolling.
        .onTapGesture {}
        .onLongPressGesture(minimumDuration: 0.35, perform: options)
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: "Message options") { store.sheet = .message(message) }
    }

    private var header: some View {
        HStack(spacing: 7) {
            Button { if message.webhook == nil { store.sheet = .profile(message.authorId) } } label: { AuthorName(message: message) }
                .buttonStyle(.plain)
            Text(message.date, style: .time).font(.bro(.caption1)).foregroundStyle(Color.soft)
            if message.pinned { Image(systemName: "pin.fill").font(.bro(.caption2)).foregroundStyle(Color.soft).accessibilityLabel("Pinned") }
        }
    }

    @ViewBuilder private var reply: some View {
        HStack(spacing: 6) {
            Image(systemName: "arrowshape.turn.up.left.fill").font(.bro(.caption2))
            if let r = message.replyTo {
                let text = Markdown.plain(r.content)
                Button { store.jumpTo = r.id } label: {
                    HStack(spacing: 5) {
                        Text(r.webhookName ?? store.name(r.authorId)).font(.bro(.footnote, .semibold))
                        Text(text.isEmpty ? (r.hasAttachments ? "Sent a file" : "Sent a message") : text)
                    }
                    .lineLimit(1)
                }
                .buttonStyle(.plain)
            } else {
                Text("Original message was deleted").italic()
            }
        }
        .font(.bro(.footnote))
        .foregroundStyle(Color.soft)
        .padding(.leading, 52)
    }

    private var reactions: some View {
        Flow(spacing: 6) {
            ForEach(message.reactions, id: \.emoji) { r in
                let mine = r.userIds.contains(store.me?.id ?? "")
                Button { store.react(message, r.emoji) } label: {
                    HStack(spacing: 5) {
                        EmojiView(emoji: r.emoji, size: 17)
                        Text("\(r.userIds.count)").font(.bro(.footnote, .semibold))
                    }
                    .padding(.horizontal, 9)
                    .frame(height: 30)
                    .background(mine ? Color.go.opacity(0.22) : Color.field, in: Capsule())
                    .overlay(Capsule().stroke(mine ? Color.go : .clear))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(r.emoji), \(r.userIds.map(store.name).joined(separator: ", "))")
            }
        }
        .padding(.top, 2)
    }
}

/** Puts things in rows, starting a new one when they don't fit. */
struct Flow: Layout {
    var spacing: CGFloat

    private func arrange(_ width: CGFloat, _ subviews: Subviews) -> (CGSize, [CGPoint]) {
        var points: [CGPoint] = []
        var x: CGFloat = 0
        var y: CGFloat = 0
        var row: CGFloat = 0
        var widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > width {
                x = 0
                y += row + spacing
                row = 0
            }
            points.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            row = max(row, size.height)
            widest = max(widest, x - spacing)
        }
        return (CGSize(width: widest, height: y + row), points)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(proposal.width ?? .infinity, subviews).0
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let points = arrange(bounds.width, subviews).1
        for (view, p) in zip(subviews, points) {
            view.place(at: CGPoint(x: bounds.minX + p.x, y: bounds.minY + p.y), proposal: .unspecified)
        }
    }
}

struct PendingRow: View {
    var channelId: String
    var message: PendingMessage

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Avatar(user: Store.shared.me, size: 40)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 7) {
                    Text(Store.shared.me?.displayName ?? "").font(.bro(.body, .semibold))
                    if message.error == nil { Text("Sending").font(.bro(.caption1)).foregroundStyle(Color.soft) }
                }
                MessageText(text: message.content)
                ForEach(message.attachments) { Text($0.name).font(.bro(.footnote)).foregroundStyle(Color.soft) }
                if let error = message.error {
                    ErrorText(error)
                    HStack(spacing: 18) {
                        Button("Try again") { Store.shared.deliver(channelId, message.nonce) }
                        Button("Discard", role: .destructive) { Store.shared.dropPending(channelId, message.nonce) }
                    }
                    .font(.bro(.subheadline, .semibold))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .opacity(message.error == nil ? 0.6 : 1)
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
    }
}

// MARK: - Files

struct AttachmentView: View {
    var attachment: Attachment
    /** Missing while it's being sent. */
    var message: Message?
    /** Set in galleries, where everything is the same size. */
    var tile: CGSize?
    @State private var open = false
    @State private var shared: SharedFile?
    @State private var action = Action()

    /** Reserves the right space before a picture loads, so the chat doesn't jump. */
    private var size: CGSize {
        if let tile { return tile }
        guard let w = attachment.width, let h = attachment.height, w > 0, h > 0 else { return CGSize(width: 260, height: 180) }
        let scale = min(1, 270 / CGFloat(w), 320 / CGFloat(h))
        return CGSize(width: max(60, CGFloat(w) * scale), height: max(44, CGFloat(h) * scale))
    }

    var body: some View {
        Group {
            if attachment.isImage {
                press {
                    GifPicture(video: attachment.videoUrl, url: Store.shared.media(attachment.type == "image/gif" ? attachment.url : attachment.thumbUrl ?? attachment.url)) { failed in
                        ZStack {
                            Color.field
                            if failed { Label(attachment.name, systemImage: "photo").font(.bro(.footnote)).foregroundStyle(Color.soft).padding(8) }
                        }
                    }
                    .frame(width: size.width, height: size.height)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                }
                .accessibilityLabel(attachment.name)
                .overlay(alignment: .topTrailing) {
                    if message != nil, let gif = Store.shared.favorite(from: attachment) { FavoriteButton(gif: gif) }
                }
            } else if attachment.isVideo {
                press {
                    ZStack {
                        VideoThumb(attachment: attachment)
                        Image(systemName: "play.fill").font(.bro(.title2)).foregroundStyle(.white).frame(width: 54, height: 54).background(.black.opacity(0.55), in: Circle())
                    }
                    .frame(width: size.width, height: size.height)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                }
                .accessibilityLabel("Play \(attachment.name)")
            } else {
                file
            }
        }
        .buttonStyle(.plain)
        .fullScreenCover(isPresented: $open) { MediaViewer(attachment: attachment) }
        .sheet(item: $shared) { ShareSheet(url: $0.url) }
    }

    private func hold() {
        guard let message else { return }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        Store.shared.sheet = .file(attachment, message)
    }

    /** Opens when tapped, and offers its link when held. */
    private func press(@ViewBuilder _ label: () -> some View) -> some View {
        label()
            .contentShape(Rectangle())
            .onTapGesture { open = true }
            .onLongPressGesture(minimumDuration: 0.35, perform: hold)
            .accessibilityElement(children: .ignore)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction(named: "File options", hold)
    }

    private var file: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Image(systemName: attachment.isAudio ? "waveform" : "doc.fill").font(.bro(.title2)).foregroundStyle(Color.accentText)
                VStack(alignment: .leading, spacing: 1) {
                    Text(attachment.name).font(.bro(.body, .medium)).lineLimit(1).truncationMode(.middle)
                    Text(formatBytes(Double(attachment.size))).font(.bro(.footnote)).foregroundStyle(Color.soft)
                }
                Spacer(minLength: 4)
                Button {
                    action.run {
                        guard let url = Store.shared.media(attachment.url, download: true) else { return }
                        shared = SharedFile(url: try await Files.download(url, name: attachment.name))
                    }
                } label: {
                    if action.busy { ProgressView().frame(width: 40, height: 40) } else { Image(systemName: "arrow.down.circle").font(.bro(.title2)).frame(width: 40, height: 40) }
                }
                .accessibilityLabel("Download \(attachment.name)")
            }
            if attachment.isAudio, let url = Store.shared.media(attachment.url) { AudioPlayer(url: url) }
            ErrorText(action.error)
        }
        .padding(10)
        .frame(maxWidth: 320)
        .background(Color.field, in: RoundedRectangle(cornerRadius: 10))
        .contentShape(Rectangle())
        .onTapGesture {}
        .onLongPressGesture(minimumDuration: 0.35, perform: hold)
        .accessibilityAction(named: "File options", hold)
    }
}

private struct VideoThumb: View {
    var attachment: Attachment
    @State private var image: UIImage?
    @State private var noPoster = false
    @MainActor private static var known: [String: UIImage] = [:]
    private var poster: URL? { noPoster ? nil : Store.shared.media(attachment.thumbUrl) }

    var body: some View {
        ZStack {
            Color.black
            if let image {
                Image(uiImage: image).resizable().aspectRatio(contentMode: .fit)
            } else if let poster {
                RemoteImage(url: poster) { failed in Color.clear.onAppear { if failed { noPoster = true } } }
            }
        }
        .task(id: noPoster) {
            if poster != nil || attachment.isPlayer { return }
            if let ready = Self.known[attachment.id] {
                image = ready
                return
            }
            guard let url = Store.shared.media(attachment.url) else { return }
            let maker = AVAssetImageGenerator(asset: AVURLAsset(url: url))
            maker.appliesPreferredTrackTransform = true
            maker.maximumSize = CGSize(width: 640, height: 640)
            guard let frame = try? await maker.image(at: CMTime(seconds: 0.1, preferredTimescale: 600)).image else { return }
            let made = UIImage(cgImage: frame)
            Self.known[attachment.id] = made
            image = made
        }
    }
}

private struct AudioPlayer: View {
    var url: URL
    @State private var player: AVPlayer?
    @State private var playing = false
    @State private var position = 0.0
    @State private var length = 0.0
    @State private var failed = false

    var body: some View {
        if failed {
            Text("This format can't play here, but you can download it.").font(.bro(.footnote)).foregroundStyle(Color.soft)
        } else {
            controls
        }
    }

    private var controls: some View {
        HStack(spacing: 10) {
            Button {
                let current = player ?? AVPlayer(url: url)
                player = current
                if playing { current.pause() } else {
                    Sounds.shared.useAppSession()
                    if length > 0 && position >= length - 0.2 { current.seek(to: .zero) }
                    current.play()
                }
                playing.toggle()
            } label: {
                Image(systemName: playing ? "pause.fill" : "play.fill").frame(width: 40, height: 36)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(playing ? "Pause" : "Play")
            ProgressView(value: length > 0 ? min(1, position / length) : 0)
        }
        .task(id: playing) {
            while playing && !Task.isCancelled {
                if player?.currentItem?.status == .failed {
                    playing = false
                    failed = true
                }
                position = player?.currentTime().seconds ?? 0
                let total = player?.currentItem?.duration.seconds ?? 0
                length = total.isFinite ? total : 0
                if length > 0 && position >= length - 0.1 { playing = false }
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
        .onDisappear {
            player?.pause()
            playing = false
        }
    }
}

/** A picture or video on its own, full screen. */
private struct MediaViewer: View {
    var attachment: Attachment
    @Environment(\.dismiss) private var dismiss
    @State private var scale = 1.0
    @State private var settled = 1.0
    @State private var offset = CGSize.zero
    @State private var moved = CGSize.zero
    @State private var player: AVPlayer?
    @State private var shared: SharedFile?
    @State private var action = Action()

    var body: some View {
        ZStack(alignment: .top) {
            Color.black.ignoresSafeArea()
            if attachment.isPlayer {
                if let url = URL(string: attachment.url) { WebPlayer(url: url).padding(.top, 52) }
            } else if attachment.isVideo {
                if let player { VideoPlayer(player: player).ignoresSafeArea(edges: .bottom).padding(.top, 52) }
            } else {
                GifPicture(video: attachment.videoUrl, url: Store.shared.media(attachment.url), fill: false) { failed in
                    if failed { Text("Couldn't load this picture").foregroundStyle(.white) } else { ProgressView().tint(.white) }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .scaleEffect(scale)
                .offset(offset)
                .gesture(zoom.simultaneously(with: drag))
                .onTapGesture(count: 2) { withAnimation { if scale > 1 { reset() } else { scale = 2.5; settled = 2.5 } } }
            }
            HStack {
                Button { dismiss() } label: { Image(systemName: "xmark").frame(width: 48, height: 48) }.accessibilityLabel("Close")
                Text(attachment.name).font(.bro(.subheadline)).lineLimit(1).frame(maxWidth: .infinity)
                if attachment.isPlayer, let page = attachment.link.flatMap({ URL(string: $0) }) {
                    Link(destination: page) { Image(systemName: "safari").frame(width: 48, height: 48) }.accessibilityLabel("Open in browser")
                } else {
                    Button {
                        action.run {
                            guard let url = Store.shared.media(attachment.url, download: true) else { return }
                            shared = SharedFile(url: try await Files.download(url, name: attachment.name))
                        }
                    } label: {
                        if action.busy { ProgressView().tint(.white).frame(width: 48, height: 48) } else { Image(systemName: "square.and.arrow.up").frame(width: 48, height: 48) }
                    }
                    .accessibilityLabel("Save or share")
                }
            }
            .foregroundStyle(.white)
            .background(.black.opacity(0.4))
        }
        .sheet(item: $shared) { ShareSheet(url: $0.url) }
        .onAppear {
            guard attachment.isVideo, let url = Store.shared.media(attachment.url) else { return }
            Sounds.shared.useAppSession()
            if attachment.isPlayer { return }
            let made = AVPlayer(url: url)
            player = made
            made.play()
        }
        .onDisappear { player?.pause() }
    }

    private func reset() {
        scale = 1
        settled = 1
        offset = .zero
        moved = .zero
    }

    private var zoom: some Gesture {
        MagnifyGesture()
            .onChanged { scale = min(6, max(1, settled * $0.magnification)) }
            .onEnded { _ in
                settled = scale
                if scale <= 1 { withAnimation { reset() } }
            }
    }

    private var drag: some Gesture {
        DragGesture()
            .onChanged { offset = CGSize(width: moved.width + $0.translation.width, height: moved.height + $0.translation.height) }
            .onEnded {
                // Pulling down on a picture that isn't zoomed closes it.
                if scale <= 1 && abs($0.translation.height) > 110 { return dismiss() }
                if scale <= 1 { withAnimation { reset() } } else { moved = offset }
            }
    }
}

private struct EmbedCard: View {
    var embed: Embed
    var message: Message?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let parts = embed.parts {
                ForEach(Array(parts.enumerated()), id: \.offset) { _, part in PartView(part: part, message: message) }
            } else {
                plain
            }
        }
        .padding(12)
        .padding(.leading, 4)
        .frame(maxWidth: 340, alignment: .leading)
        .background(Color.field.opacity(0.6))
        .overlay(alignment: .leading) { Rectangle().fill(Color(css: embed.color) ?? .go).frame(width: 4) }
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    private var plain: some View {
        Group {
            if let site = embed.site { Text(site).font(.bro(.caption1)).foregroundStyle(Color.soft) }
            if let title = embed.title {
                if let url = embed.url.flatMap({ URL(string: $0) }) {
                    Link(title, destination: url).font(.bro(.headline))
                } else {
                    Text(title).font(.bro(.headline))
                }
            }
            if let text = embed.description { MarkdownText(text: text, small: true) }
            ForEach(Array((embed.fields ?? []).enumerated()), id: \.offset) { _, field in
                VStack(alignment: .leading, spacing: 1) {
                    Text(field.name).font(.bro(.footnote, .bold))
                    MarkdownText(text: field.value, small: true)
                }
            }
            if let video = embed.video {
                AttachmentView(attachment: video, message: message)
            } else if let image = embed.imageUrl.flatMap({ URL(string: $0) }) {
                if let width = embed.imageWidth, let height = embed.imageHeight, width > 0, height > 0 {
                    // Taking up the right space from the start keeps the chat from jumping.
                    RemoteImage(url: image, fill: false) { _ in Color.field }
                        .aspectRatio(max(width / height, 0.2), contentMode: .fit)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                        .frame(maxHeight: 260)
                } else {
                    RemoteImage(url: image, fill: false) { _ in Color.field.frame(height: 120) }
                        .frame(maxWidth: .infinity, maxHeight: 260)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                }
            }
            if let footer = embed.footer { Text(footer).font(.bro(.caption1)).foregroundStyle(Color.soft) }
        }
    }
}

/** One piece of a card's layout. */
private struct PartView: View {
    var part: EmbedPart
    var message: Message?

    var body: some View {
        switch part.type {
        case "text":
            HStack(alignment: .top, spacing: 10) {
                MarkdownText(text: part.text ?? "", small: true).frame(maxWidth: .infinity, alignment: .leading)
                if let thumb = part.thumbUrl {
                    AttachmentView(
                        attachment: EmbedMedia(url: thumb, label: part.thumbLabel).linked.attachment(nil, width: nil, height: nil),
                        message: message, tile: CGSize(width: 60, height: 60)
                    )
                }
                if let button = part.button { PartButton(button: button) }
            }
        case "media":
            let items = part.items ?? []
            if items.count == 1 {
                PartMedia(item: items[0], message: message)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(stride(from: 0, to: items.count, by: 2)), id: \.self) { i in
                        HStack(spacing: 6) {
                            PartMedia(item: items[i], message: message, tile: Self.tile)
                            if i + 1 < items.count { PartMedia(item: items[i + 1], message: message, tile: Self.tile) }
                        }
                    }
                }
            }
        case "buttons":
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array((part.buttons ?? []).enumerated()), id: \.offset) { _, button in PartButton(button: button) }
            }
        case "divider":
            if part.line == true { Divider() }
        default:
            EmptyView()
        }
    }

    /** Two of them fit next to each other on the narrowest phones. */
    private static let tile = CGSize(width: 126, height: 96)
}

private struct PartButton: View {
    var button: EmbedButton

    var body: some View {
        if let url = URL(string: button.url) {
            Link(destination: url) {
                Label(button.label, systemImage: "arrow.up.right").font(.bro(.footnote, .semibold)).lineLimit(1)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(Color.ink.opacity(0.1), in: Capsule())
            }
            .foregroundStyle(Color.ink)
            .fixedSize()
        }
    }
}

private struct PartMedia: View {
    var item: EmbedMedia
    var message: Message?
    var tile: CGSize?
    @State private var shown = false
    @State private var broken = false

    var body: some View {
        let linked = item.linked
        if item.spoiler == true && !shown {
            Button { shown = true } label: {
                Text("Spoiler").font(.bro(.subheadline, .semibold)).foregroundStyle(Color.soft)
                    .frame(width: tile?.width ?? 240, height: tile?.height ?? 135)
                    .background(Color.field, in: RoundedRectangle(cornerRadius: 10))
            }
            .buttonStyle(.plain)
        } else if broken, let url = URL(string: item.url) {
            Link(item.video == true ? "Open video" : "Open picture", destination: url).font(.bro(.subheadline))
        } else if tile != nil || (item.width != nil && item.height != nil) {
            AttachmentView(attachment: linked.attachment(nil, width: item.width, height: item.height), message: message, tile: tile)
        } else {
            LinkedPicture(image: linked, message: message) { broken = true }
        }
    }
}

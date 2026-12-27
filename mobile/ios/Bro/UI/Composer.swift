import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct Composer: View {
    var channel: Channel

    @MainActor
    @Observable
    final class Item: Identifiable {
        let id = UUID()
        var name: String
        var preview: UIImage?
        var progress = 0.0
        var preparing = true
        /** How far it is with making a large video smaller. */
        var shrinking: Double?
        var done: Attachment?
        var error: String?
        /** What was picked, so cropping again starts from the full picture. */
        var original: PickedFile?
        var box: CropBox?
        @ObservationIgnored var task: Task<Void, Never>?
        init(name: String) { self.name = name }
    }

    private struct Suggestion: Identifiable {
        var insert: String
        var label: String
        var detail: String
        var user: User?
        var emoji: String?
        var id: String { insert + detail }
    }

    @State private var store = Store.shared
    @State private var items: [Item] = []
    @State private var picking = false
    @State private var picked: [PhotosPickerItem] = []
    @State private var choosingFiles = false
    @State private var takingPhoto = false
    @State private var cropping: Item?
    @State private var editText = ""
    @State private var lastTyping = Date.distantPast
    @State private var focused = false
    @State private var focusRequests = 0

    private var editing: Message? { store.editing.flatMap { $0.channelId == channel.id ? $0 : nil } }
    private var text: Binding<String> {
        Binding(
            get: { editing == nil ? store.drafts[channel.id] ?? "" : editText },
            set: { new in
                if editing != nil { return editText = new }
                store.setDraft(channel.id, String(new.prefix(Limits.messageLength + 500)))
                if !new.isEmpty && Date().timeIntervalSince(lastTyping) > 4 {
                    lastTyping = Date()
                    Socket.shared.send(["op": "typing", "channelId": channel.id])
                }
            }
        )
    }

    private var hint: String { channel.type == .dm ? "Message \(store.title(channel))" : "Message #\(channel.name)" }

    var body: some View {
        let trimmed = text.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let tooLong = trimmed.count > Limits.messageLength
        let uploading = items.contains { $0.done == nil && $0.error == nil }
        let ready = !uploading && !tooLong && (!trimmed.isEmpty || items.contains { $0.done != nil } || editing?.attachments.isEmpty == false)

        VStack(spacing: 6) {
            typing
            suggestions
            context
            if !items.isEmpty { files }
            HStack(alignment: .bottom, spacing: 8) {
                if editing == nil {
                    Menu {
                        Button("Photos and videos", systemImage: "photo.on.rectangle") { picking = true }
                        if UIImagePickerController.isSourceTypeAvailable(.camera) {
                            Button("Take a photo", systemImage: "camera") { takingPhoto = true }
                        }
                        Button("Files", systemImage: "folder") { choosingFiles = true }
                        if store.klipyKey != nil {
                            Button("GIFs", systemImage: "photo.stack") { store.sheet = .gifs(channel.id) }
                        }
                        Button("Emoji", systemImage: "face.smiling") { store.sheet = .emoji(channel.id) }
                    } label: {
                        Image(systemName: "plus").font(.bro(.title3, .semibold)).frame(width: 40, height: 40).background(Color.field, in: Circle())
                    }
                    .accessibilityLabel("Add files")
                }
                MessageBox(text: text, label: hint, focusRequests: focusRequests, focused: $focused, paste: editing == nil ? paste : nil)
                    .overlay(alignment: .leading) {
                        if text.wrappedValue.isEmpty {
                            Text(hint)
                                .foregroundStyle(Color(uiColor: .placeholderText))
                                .lineLimit(1)
                                .padding(.horizontal, MessageBox.inset.left)
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                    }
                    .background(Color.field, in: RoundedRectangle(cornerRadius: 20))
                Button { submit(trimmed) } label: {
                    Image(systemName: editing == nil ? "arrow.up" : "checkmark")
                        .font(.bro(.body, .bold))
                        .foregroundStyle(ready ? Color.goInk : Color.soft)
                        .frame(width: 40, height: 40)
                        .background(ready ? Color.go : Color.field, in: Circle())
                }
                .disabled(!ready)
                .accessibilityLabel(editing == nil ? "Send" : "Save")
            }
            if tooLong { ErrorText("Messages can be up to \(Limits.messageLength) characters. This one is \(trimmed.count).") }
        }
        .padding(.horizontal, 10)
        .padding(.top, 4)
        .padding(.bottom, 8)
        .background(Color.page)
        .photosPicker(isPresented: $picking, selection: $picked, maxSelectionCount: max(1, Limits.attachments - items.count), matching: .any(of: [.images, .videos]), preferredItemEncoding: .compatible)
        .onChange(of: picked) { _, chosen in
            for item in chosen {
                add(name: "Photo") {
                    guard let media = try await item.loadTransferable(type: PickedMedia.self) else { throw ApiError(status: 0, message: "Couldn't read that file") }
                    return media.url
                }
            }
            if !chosen.isEmpty { picked = [] }
        }
        .sheet(isPresented: $choosingFiles) {
            FilePicker { urls in
                choosingFiles = false
                for url in urls { add(name: url.lastPathComponent) { try Files.keep(url) } }
            }
            .ignoresSafeArea()
        }
        .fullScreenCover(isPresented: $takingPhoto) {
            CameraPicker { image in
                takingPhoto = false
                if let image { add(name: "Photo") { try Files.save(image, as: "photo.jpg") } }
            }
            .ignoresSafeArea()
        }
        .fullScreenCover(item: $cropping) { item in
            if let original = item.original {
                CropView(url: original.url, start: item.box) { file, box in replace(item, file, box) }
            }
        }
        .onChange(of: store.editing) { _, message in
            guard let message, message.channelId == channel.id else { return }
            editText = message.content
            focusRequests += 1
        }
        .onChange(of: store.replyingTo[channel.id]) { _, message in if message != nil { focusRequests += 1 } }
        .onDisappear { for item in items { item.task?.cancel() } }
    }

    // MARK: Above the box

    @ViewBuilder private var typing: some View {
        let now = Date()
        let names = (store.typing[channel.id] ?? [:]).filter { $0.value > now && $0.key != store.me?.id }.keys.map(store.name).sorted()
        if !names.isEmpty {
            Text(names.count > 3 ? "Several people are typing" : "\(names.formatted(.list(type: .and))) \(names.count == 1 ? "is" : "are") typing")
                .font(.bro(.caption1))
                .foregroundStyle(Color.soft)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.leading, 6)
        }
    }

    @ViewBuilder private var context: some View {
        if editing != nil {
            bar("pencil", "Editing your message") {
                store.editing = nil
                editText = ""
            }
        } else if let reply = store.replyingTo[channel.id] {
            bar("arrowshape.turn.up.left.fill", "Replying to \(reply.webhook?.name ?? store.name(reply.authorId))") { store.replyingTo[channel.id] = nil }
        }
    }

    private func bar(_ icon: String, _ label: String, cancel: @escaping () -> Void) -> some View {
        HStack {
            Label(label, systemImage: icon).font(.bro(.footnote, .semibold)).lineLimit(1)
            Spacer()
            Button(action: cancel) { Image(systemName: "xmark.circle.fill").frame(width: 36, height: 32) }.accessibilityLabel("Cancel")
        }
        .foregroundStyle(Color.soft)
        .padding(.leading, 12)
        .background(Color.field, in: RoundedRectangle(cornerRadius: 10))
    }

    private var files: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(items) { item in
                    ZStack(alignment: .topTrailing) {
                        VStack(spacing: 4) {
                            if let preview = item.preview {
                                Image(uiImage: preview).resizable().aspectRatio(contentMode: .fill).frame(width: 84, height: 62).clipped()
                            } else {
                                Image(systemName: "doc.fill").font(.bro(.title2)).foregroundStyle(Color.soft).frame(width: 84, height: 62)
                            }
                            Text(item.error ?? (item.shrinking != nil ? "Shrinking" : item.preparing ? "Preparing" : item.name))
                                .font(.bro(.caption2))
                                .foregroundStyle(item.error == nil ? Color.soft : Color.dangerText)
                                .lineLimit(item.error == nil ? 1 : 3)
                                .padding(.horizontal, 5)
                            if item.done == nil && item.error == nil { ProgressView(value: item.shrinking ?? item.progress).padding(.horizontal, 6) }
                        }
                        .padding(.bottom, 6)
                        .frame(width: item.error == nil ? 84 : 130)
                        .background(Color.field)
                        .clipShape(RoundedRectangle(cornerRadius: 9))
                        Button {
                            item.task?.cancel()
                            items.removeAll { $0.id == item.id }
                        } label: {
                            Image(systemName: "xmark").font(.bro(.caption1, .bold)).foregroundStyle(.white).frame(width: 24, height: 24).background(.black.opacity(0.6), in: Circle())
                        }
                        .padding(3)
                        .accessibilityLabel("Remove \(item.name)")
                        if let original = item.original, Files.canCrop(original.url) {
                            Button { cropping = item } label: {
                                Image(systemName: "crop").font(.bro(.caption1, .bold)).foregroundStyle(.white).frame(width: 24, height: 24).background(.black.opacity(0.6), in: Circle())
                            }
                            .padding(3)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityLabel("Crop \(item.name)")
                        }
                    }
                }
            }
        }
        .scrollIndicators(.hidden)
    }

    // MARK: Suggestions

    @ViewBuilder private var suggestions: some View {
        let (word, list) = find()
        if !list.isEmpty {
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(list) { s in
                        Button {
                            text.wrappedValue = String(text.wrappedValue.dropLast(word.count)) + s.insert
                        } label: {
                            HStack(spacing: 10) {
                                if let user = s.user { Avatar(user: user, size: 26) } else if let emoji = s.emoji { EmojiView(emoji: emoji, size: 22) }
                                Text(s.label).font(.bro(.body, .semibold)).foregroundStyle(Color.ink)
                                Text(s.detail).font(.bro(.footnote)).foregroundStyle(Color.soft).lineLimit(1)
                                Spacer()
                            }
                            .padding(.horizontal, 12)
                            .frame(height: 42)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .frame(height: min(210, CGFloat(list.count) * 42))
            .background(Color.field, in: RoundedRectangle(cornerRadius: 12))
        }
    }

    private func find() -> (String, [Suggestion]) {
        let current = text.wrappedValue
        guard focused, let word = current.split(separator: " ", omittingEmptySubsequences: false).last?.split(separator: "\n", omittingEmptySubsequences: false).last.map(String.init) else { return ("", []) }
        let members = store.members(channel).compactMap { store.users[$0] }
        if current.hasPrefix("/") && word.count == current.count {
            let typed = word.dropFirst().lowercased()
            let list = members.filter(\.isBot).flatMap { bot in
                bot.commands.filter { $0.name.hasPrefix(typed) }.map { c in
                    Suggestion(insert: "/\(c.name) ", label: "/\(c.name) \(c.usage)", detail: c.description.isEmpty ? bot.displayName : c.description, user: bot)
                }
            }
            return (word, Array(list.prefix(8)))
        }
        if word.hasPrefix("@") {
            let typed = word.dropFirst().lowercased()
            var list = members
                .filter { !$0.disabled && ($0.username.hasPrefix(typed) || $0.displayName.lowercased().hasPrefix(typed)) }
                .map { Suggestion(insert: "@\($0.username) ", label: $0.displayName, detail: "@\($0.username)", user: $0) }
            if "everyone".hasPrefix(typed) && (channel.serverId == nil || store.canManage(channel.serverId)) {
                list.append(Suggestion(insert: "@everyone ", label: "@everyone", detail: "Notify everybody here"))
            }
            return (word, Array(list.prefix(8)))
        }
        if word.hasPrefix(":"), word.count > 2 {
            return (word, Emoji.search(String(word.dropFirst()), limit: 6).map { Suggestion(insert: "\($0) ", label: Emoji.code($0), detail: "", emoji: $0) })
        }
        return ("", [])
    }

    // MARK: Sending

    private func add(name: String, _ get: @escaping () async throws -> URL) {
        guard items.count < Limits.attachments else { return store.say("Up to \(Limits.attachments) files per message", bad: true) }
        let item = Item(name: name)
        items.append(item)
        start(item) { try await Files.prepare(try await get()) { item.shrinking = $0 } }
    }

    private func paste(_ copied: [NSItemProvider]) {
        for item in copied { add(name: "Pasted") { try await Pasted.load(item) } }
    }

    /** Swaps a picture for its cropped version, which uploads in its place. */
    private func replace(_ old: Item, _ file: PickedFile, _ box: CropBox) {
        guard let index = items.firstIndex(where: { $0.id == old.id }) else { return }
        old.task?.cancel()
        let item = Item(name: file.name)
        item.original = old.original
        item.box = box
        items[index] = item
        start(item) { file }
    }

    private func start(_ item: Item, _ get: @escaping () async throws -> PickedFile) {
        item.task = Task {
            do {
                let file = try await get()
                if item.original == nil { item.original = file }
                item.name = file.name
                item.preview = file.preview
                item.preparing = false
                item.shrinking = nil
                item.done = try await Api.upload(file) { item.progress = $0 }
            } catch is CancellationError {
            } catch {
                item.preparing = false
                item.shrinking = nil
                item.error = errorText(error)
            }
        }
    }

    private func submit(_ content: String) {
        if let message = editing {
            store.editing = nil
            editText = ""
            if content != message.content {
                attempt { try await Api.raw("PATCH", "channels/\(message.channelId)/messages/\(message.id)", ["content": content]) }
            }
            return
        }
        store.sendMessage(channel.id, content, items.compactMap(\.done), replyTo: store.replyingTo[channel.id]?.id)
        items = []
        store.setDraft(channel.id, "")
        store.replyingTo[channel.id] = nil
        lastTyping = .distantPast
    }
}

/** Hands over its own copies, so there's no permission to lose and files still in iCloud are fetched first. */
private struct FilePicker: UIViewControllerRepresentable {
    var done: ([URL]) -> Void

    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        var done: ([URL]) -> Void
        init(done: @escaping ([URL]) -> Void) { self.done = done }
        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { done(urls) }
        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { done([]) }
    }

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
        picker.allowsMultipleSelection = true
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIDocumentPickerViewController, context: Context) {}
}

/** The same emoji list the website uses. */
enum Emoji {
    struct Group: Decodable, Identifiable {
        var name: String
        /** [emoji, its codes, words that find it]. Skin tones add the plain emoji and which tone it is. */
        var emoji: [[String]]
        var id: String { name }
    }

    struct Grid: Identifiable {
        var name: String
        var emoji: [String]
        var id: String { name }
    }

    static let groups: [Group] = {
        guard let url = Bundle.main.url(forResource: "emoji", withExtension: "json"), let data = try? Data(contentsOf: url) else { return [] }
        return (try? JSONDecoder().decode([Group].self, from: data)) ?? []
    }()
    private static let codes = Dictionary(groups.flatMap(\.emoji).map { ($0[0], ":\($0[1].split(separator: " ")[0]):") }, uniquingKeysWith: { first, _ in first })
    /** Plain emoji to its skin tones, by number. */
    private static let toned = groups.flatMap(\.emoji).filter { $0.count == 5 }.reduce(into: [String: [String: String]]()) { $0[$1[3], default: [:]][$1[4]] = $1[0] }
    /** What the picker shows for each skin tone. */
    static let grids: [String: [Grid]] = Dictionary(uniqueKeysWithValues: tones.map { tone in
        (tone, groups.map { group in Grid(name: group.name, emoji: group.emoji.filter { $0.count < 5 }.map { toned[$0[0]]?[tone] ?? $0[0] }) })
    })
    static let tones = ["", "1", "2", "3", "4", "5"]
    static func wave(_ tone: String) -> String { toned["👋"]?[tone] ?? "👋" }

    /** An emoji's main code, such as :flag_cw:. Custom emoji are already codes. */
    static func code(_ emoji: String) -> String { codes[emoji] ?? emoji }
    static let quick = ["👍", "❤️", "😂", "🔥"]

    @MainActor static func search(_ query: String, limit: Int = 60) -> [String] {
        let q = query.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ": "))
        let tone = Local.load("tone", "")
        // Exact codes come first, then main codes, other codes and words that start with it, then anything containing it, then skin tones.
        var ranks: [[String]] = Array(repeating: [], count: 6)
        for item in groups.flatMap(\.emoji) {
            let names = item[1].split(separator: " ")
            let shown = item.count < 5 ? toned[item[0]]?[tone] ?? item[0] : item[0]
            if names.contains(where: { $0 == q }) {
                ranks[0].append(shown)
            } else if item.count == 5 {
                if item[1].contains(q) { ranks[5].append(shown) }
            } else if item[1].hasPrefix(q) {
                ranks[1].append(shown)
            } else if names.contains(where: { $0.hasPrefix(q) }) {
                ranks[2].append(shown)
            } else if item[2].split(separator: " ").contains(where: { $0.hasPrefix(q) }) {
                ranks[3].append(shown)
            } else if item[1].contains(q) || item[2].contains(q) {
                ranks[4].append(shown)
            }
        }
        var found: [String] = []
        for emoji in Store.shared.serversHereFirst.flatMap({ $0.emojis ?? [] }) + Store.shared.otherEmojis where emoji.name.contains(q) && !found.contains(":\(emoji.name):") {
            found.append(":\(emoji.name):")
        }
        var seen = Set(found)
        for emoji in ranks.joined() where found.count < limit && seen.insert(emoji).inserted { found.append(emoji) }
        return Array(found.prefix(limit))
    }

    /** Leaves out custom ones that have been deleted. */
    @MainActor static var recent: [String] { Local.load("emoji", quick).filter { !$0.hasPrefix(":") || Store.shared.emoji($0) != nil } }
    @MainActor static func used(_ emoji: String) { Local.save("emoji", Array(([emoji] + recent.filter { $0 != emoji }).prefix(16))) }
}

import PhotosUI
import SwiftUI

struct ServerSettings: View {
    var server: Server
    @State private var store = Store.shared
    @State private var name: String
    @State private var action = Action()

    init(server: Server) {
        self.server = server
        _name = State(initialValue: server.name)
    }

    var body: some View {
        Form {
            Section {
                ImageField(path: "servers/\(server.id)", field: "iconFileId", hasImage: server.iconUrl != nil) {
                    Picture(id: server.id, name: server.name, url: server.iconUrl, size: 72)
                }
            }
            Section("Server name") {
                TextField("Server name", text: $name)
                SubmitButton("Save", action, disabled: name.isEmpty || name == server.name) {
                    action.run { try await Api.raw("PATCH", "servers/\(server.id)", ["name": name]) }
                }
            }
            Section {
                NavigationLink("Channels") { ChannelSettings(serverId: server.id) }
                NavigationLink("People") { MemberSettings(serverId: server.id) }
                NavigationLink("Emoji") { EmojiSettings(serverId: server.id) }
                NavigationLink("Invites") { InviteSettings(server: server) }
                NavigationLink("Webhooks") { WebhookSettings(server: server) }
            }
            if store.role(server.id) == .owner {
                Section {
                    ConfirmButton(
                        title: "Delete \(server.name)?", message: "Every channel, message and file in it will be gone for everyone. This can't be undone.",
                        action: "Delete server", run: { try await Api.raw("DELETE", "servers/\(server.id)") }, label: { Text("Delete server") }
                    )
                } footer: {
                    Text("Every channel, message and file in it goes too. This can't be undone.")
                }
            }
        }
        .titled(server.name)
    }
}

private struct ChannelSettings: View {
    var serverId: String
    @State private var store = Store.shared

    var body: some View {
        let channels = store.server(serverId)?.channels ?? []
        List {
            section("Text channels", channels.filter { $0.type == .text }, channels)
            section("Voice channels", channels.filter { $0.type == .voice }, channels)
            Button("Create channel", systemImage: "plus") { store.sheet = .createChannel(serverId, .text) }
        }
        .nightPage()
        .navigationTitle("Channels")
        .toolbar { EditButton() }
    }

    private func section(_ title: String, _ list: [Channel], _ all: [Channel]) -> some View {
        Section(title) {
            ForEach(list) { channel in
                Button { store.sheet = .editChannel(channel.id) } label: {
                    Label(channel.name, systemImage: channel.type == .voice ? "speaker.wave.2" : "number").foregroundStyle(Color.ink)
                }
            }
            .onMove { from, to in
                var moved = list
                moved.move(fromOffsets: from, toOffset: to)
                let rest = all.filter { c in !list.contains { $0.id == c.id } }
                let ids = (moved + rest).map(\.id)
                attempt { try await Api.raw("POST", "servers/\(serverId)/channel-order", ["ids": ids]) }
            }
        }
    }
}

private struct MemberSettings: View {
    var serverId: String
    @State private var store = Store.shared
    @State private var handingTo: User?

    var body: some View {
        let server = store.server(serverId)
        let mine = store.role(serverId) ?? .member
        List(server?.members ?? []) { member in
            if let user = store.users[member.userId] {
                PersonRow(user: user, note: "@\(user.username)") {
                    HStack(spacing: 12) {
                        if mine == .owner && user.id != store.me?.id {
                            Menu(member.role.label) {
                                Button("Member") { set(user, .member) }
                                Button("Admin") { set(user, .admin) }
                                if !user.isBot { Button("Owner") { handingTo = user } }
                            }
                        } else {
                            Text(member.role.label).foregroundStyle(Color.soft)
                        }
                        if mine > member.role {
                            ConfirmButton(
                                title: "Remove \(user.displayName)?", message: "They'll need a new invite to come back. Their messages stay.", action: "Remove",
                                run: { try await Api.raw("DELETE", "servers/\(serverId)/members/\(user.id)") }, label: { Image(systemName: "person.badge.minus") }
                            )
                            .accessibilityLabel("Remove \(user.displayName)")
                        }
                    }
                    .buttonStyle(.borderless)
                }
            }
        }
        .nightPage()
        .navigationTitle("People")
        .alert("Hand over this server?", isPresented: Binding(get: { handingTo != nil }, set: { if !$0 { handingTo = nil } }), presenting: handingTo) { user in
            Button("Transfer ownership", role: .destructive) { set(user, .owner) }
            Button("Cancel", role: .cancel) {}
        } message: { user in
            Text("\(user.displayName) becomes the owner and you become an admin. Only they can undo it.")
        }
    }

    private func set(_ user: User, _ role: Role) {
        attempt { try await Api.raw("PATCH", "servers/\(serverId)/members/\(user.id)", ["role": role.rawValue]) }
    }
}

private struct EmojiSettings: View {
    var serverId: String
    @State private var store = Store.shared
    @State private var name = ""
    @State private var picked: PhotosPickerItem?
    @State private var file: PickedFile?
    @State private var cropping: Cropping?
    @State private var reading = Action()
    @State private var action = Action()

    var body: some View {
        Form {
            Section {
                PhotosPicker(selection: $picked, matching: .images, preferredItemEncoding: .compatible) {
                    HStack(spacing: 12) {
                        if let file, let image = UIImage(contentsOfFile: file.url.path) {
                            Image(uiImage: image).resizable().aspectRatio(contentMode: .fit).frame(width: 36, height: 36)
                        }
                        Text(file == nil ? "Choose a picture" : "Change picture")
                    }
                }
                ErrorText(reading.error)
                TextField("Name", text: $name).textInputAutocapitalization(.never).autocorrectionDisabled()
                SubmitButton("Add emoji", action, disabled: file == nil || name.count < 2) {
                    guard let file else { return }
                    action.run {
                        let uploaded = try await Api.upload(file)
                        try await Api.raw("POST", "servers/\(serverId)/emojis", ["name": name, "fileId": uploaded.id])
                        name = ""
                        self.file = nil
                    }
                }
            } footer: {
                Text("Names use letters, numbers and underscores. Anyone in this server can use these in messages and reactions, including in their direct messages.")
            }
            let emojis = store.server(serverId)?.emojis ?? []
            if !emojis.isEmpty {
                Section("Emoji") {
                    ForEach(emojis) { emoji in
                        HStack(spacing: 12) {
                            EmojiView(emoji: ":\(emoji.name):", size: 28)
                            Text(":\(emoji.name):")
                            Spacer()
                            ConfirmButton(
                                title: "Delete :\(emoji.name):?", message: "Messages and reactions that use it will show its name instead.", action: "Delete emoji",
                                run: { try await Api.raw("DELETE", "servers/\(serverId)/emojis/\(emoji.id)") }, label: { Image(systemName: "trash") }
                            )
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Delete \(emoji.name)")
                        }
                    }
                }
            }
        }
        .nightPage()
        .navigationTitle("Emoji")
        .onChange(of: picked) { _, item in
            guard let item else { return }
            picked = nil
            reading.run {
                guard let media = try await item.loadTransferable(type: PickedMedia.self) else { throw ApiError(status: 0, message: "Couldn't read that picture") }
                guard Files.canCrop(media.url) else {
                    file = try await Files.prepare(media.url)
                    return
                }
                // iOS can't open this until the photo picker has finished closing.
                try await Task.sleep(for: .milliseconds(600))
                cropping = Cropping(url: media.url)
            }
        }
        .fullScreenCover(item: $cropping) { picture in
            CropView(url: picture.url, limit: CGSize(width: 128, height: 128)) { cut, _ in file = cut }
        }
    }
}

private struct InviteSettings: View {
    var server: Server
    @State private var items: [Invite]?
    @State private var error: String?

    private func load() async {
        do { items = try await Api.get("servers/\(server.id)/invites") } catch { self.error = errorText(error) }
    }

    var body: some View {
        Form {
            InviteForm(server: server) { Task { await load() } }
            Section("Active invites") {
                ErrorText(error)
                if items?.isEmpty == true { Text("None right now.").foregroundStyle(Color.soft) }
                ForEach(items ?? []) { invite in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(invite.code).font(.callout.monospaced())
                        Text(detail(invite)).font(.bro(.footnote)).foregroundStyle(Color.soft)
                        HStack(spacing: 18) {
                            Button("Copy link") { copy(inviteLink(invite.code), "Invite link copied") }
                            Button("Delete", role: .destructive) {
                                attempt {
                                    try await Api.raw("DELETE", "invites/\(invite.code)")
                                    await load()
                                }
                            }
                        }
                        .buttonStyle(.borderless)
                        .padding(.top, 4)
                    }
                }
            }
        }
        .nightPage()
        .navigationTitle("Invites")
        .task { await load() }
    }

    private func detail(_ i: Invite) -> String {
        let used = i.maxUses.map { "used \(i.uses) of \($0) times" } ?? "used \(i.uses) times"
        let ends = i.expiresAt.map { "expires \(Date(timeIntervalSince1970: $0 / 1000).formatted(date: .abbreviated, time: .omitted))" } ?? "never expires"
        return "By \(Store.shared.name(i.creatorId)), \(used), \(ends)"
    }
}

private struct WebhookSettings: View {
    var server: Server
    @State private var items: [Webhook]?
    @State private var error: String?
    @State private var name = ""
    @State private var channelId = ""
    @State private var action = Action()

    private func load() async {
        do { items = try await Api.get("servers/\(server.id)/webhooks") } catch { self.error = errorText(error) }
    }

    var body: some View {
        let text = server.channels.filter { $0.type == .text }
        Form {
            Section {
                TextField("Name, such as Deploys", text: $name)
                Picker("Posts in", selection: $channelId) { ForEach(text) { Text("#\($0.name)").tag($0.id) } }
                SubmitButton("Create webhook", action, disabled: name.isEmpty || channelId.isEmpty) {
                    action.run {
                        try await Api.raw("POST", "channels/\(channelId)/webhooks", ["name": name])
                        name = ""
                        await load()
                    }
                }
                if let docs = URL(string: "\(Session.server)/docs/#webhooks") { Link("How to use webhooks", destination: docs) }
            } footer: {
                Text("A webhook is a secret address that posts into a channel, so other services can send messages here.")
            }
            Section {
                ErrorText(error)
                ForEach(items ?? []) { hook in
                    HStack(spacing: 12) {
                        Picture(id: hook.name, name: hook.name, url: hook.avatarUrl, size: 38)
                        VStack(alignment: .leading) {
                            Text(hook.name)
                            Text("#\(server.channels.first { $0.id == hook.channelId }?.name ?? "")").font(.bro(.footnote)).foregroundStyle(Color.soft)
                        }
                        Spacer()
                        Button("Copy URL") { copy("\(Session.server)\(hook.path)", "Webhook URL copied. Keep it secret.") }
                        ConfirmButton(
                            title: "Delete \(hook.name)?", message: "Anything still posting to it will stop working.", action: "Delete webhook",
                            run: {
                                try await Api.raw("DELETE", "webhooks/\(hook.id)")
                                await load()
                            },
                            label: { Image(systemName: "trash") }
                        )
                        .accessibilityLabel("Delete \(hook.name)")
                    }
                    .buttonStyle(.borderless)
                }
            }
        }
        .nightPage()
        .navigationTitle("Webhooks")
        .task {
            channelId = text.first?.id ?? ""
            await load()
        }
    }
}

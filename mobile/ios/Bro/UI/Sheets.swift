import PhotosUI
import SwiftUI

struct SheetContent: View {
    var sheet: Sheet
    @State private var store = Store.shared

    var body: some View {
        NavigationStack { content }
            .tint(.accentText)
    }

    @ViewBuilder private var content: some View {
        switch sheet {
        case .addServer: AddServer()
        case .serverSettings(let id): if let server = store.server(id) { ServerSettings(server: server) }
        case .createChannel(let id, let type): CreateChannel(serverId: id, type: type)
        case .editChannel(let id): if let channel = store.channel(id) { if channel.type == .dm { EditGroup(channel: channel) } else { EditChannel(channel: channel) } }
        case .invite(let id):
            if let server = store.server(id) {
                Form { InviteForm(server: server) }.titled("Invite people").presentationDetents([.medium, .large])
            }
        case .join(let code): JoinServer(code: code)
        case .settings: SettingsView()
        case .accounts: AccountsView()
        case .profile(let id): if let user = store.users[id] { ProfileView(user: user).id(id) }
        case .newDm: NewDm()
        case .addPeople(let id): if let group = store.channel(id) { NewDm(group: group) }
        case .message(let message): MessageOptions(message: message)
        case .react(let message): EmojiPicker(title: "Add reaction") { store.react(message, $0) }
        case .file(let attachment, let message): FileOptions(attachment: attachment, message: message)
        case .forward(let message): ForwardView(message: message)
        case .emoji(let id): EmojiPicker(title: "Emoji") { store.setDraft(id, (store.drafts[id] ?? "") + $0 + " ") }
        case .gifs(let id): GifPicker(channelId: id)
        case .pins(let id): Pins(channelId: id)
        case .search(let id): SearchView(channelId: id)
        case .members(let id): MembersView(id: id)
        }
    }
}

private struct Titled: ViewModifier {
    var title: String
    @Environment(\.dismiss) private var dismiss
    func body(content: Content) -> some View {
        content
            .nightPage()
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
    }
}

extension View {
    /** A sheet's title and close button. */
    func titled(_ title: String) -> some View { modifier(Titled(title: title)) }
}

/** A form's main button. */
struct SubmitButton: View {
    var title: String
    var action: Action
    var disabled = false
    var run: () -> Void
    init(_ title: String, _ action: Action, disabled: Bool = false, run: @escaping () -> Void) {
        self.title = title
        self.action = action
        self.disabled = disabled
        self.run = run
    }

    var body: some View {
        if let error = action.error { ErrorText(error) }
        Button(action: run) {
            HStack {
                Text(title).font(.bro(.body, .semibold))
                Spacer()
                if action.busy { ProgressView() }
            }
        }
        .disabled(disabled || action.busy)
    }
}

/** The new server or channel arrives over the socket a moment after the reply. */
@MainActor
func waitFor(_ ready: () -> Bool) async {
    for _ in 0..<50 where !ready() { try? await Task.sleep(for: .milliseconds(100)) }
}

private struct AddServer: View {
    @State private var name = ""
    @State private var invite = ""
    @State private var create = Action()
    @State private var join = Action()

    var body: some View {
        Form {
            Section("Create your own") {
                TextField("Server name", text: $name)
                SubmitButton("Create", create, disabled: name.isEmpty) {
                    create.run {
                        let made: Server = try await Api.call("POST", "servers", ["name": name])
                        await showServer(made.id)
                    }
                }
            }
            Section("Join with an invite") {
                TextField("Invite link or code", text: $invite).textInputAutocapitalization(.never).autocorrectionDisabled()
                SubmitButton("Join", join, disabled: invite.isEmpty) {
                    join.run {
                        try await joinInvite(inviteCode(invite))
                    }
                }
            }
        }
        .titled("Add a server")
        .presentationDetents([.medium, .large])
    }
}

private struct CreateChannel: View {
    var serverId: String
    @State var type: ChannelType
    @State private var name = ""
    @State private var action = Action()
    private struct Made: Decodable { var id: String }

    var body: some View {
        Form {
            Picker("Type", selection: $type) {
                Text("Text").tag(ChannelType.text)
                Text("Voice").tag(ChannelType.voice)
            }
            .pickerStyle(.segmented)
            TextField(type == .text ? "movie-night" : "Game room", text: $name)
            SubmitButton("Create channel", action, disabled: name.isEmpty) {
                action.run {
                    let made: Made = try await Api.call("POST", "servers/\(serverId)/channels", ["name": name, "type": type.rawValue])
                    if type == .text {
                        await waitFor { Store.shared.channel(made.id) != nil }
                        Store.shared.open(made.id)
                    }
                    Store.shared.sheet = nil
                }
            }
        }
        .titled("Create a channel")
        .presentationDetents([.medium])
    }
}

struct LeaveGroup: View {
    var channel: Channel

    var body: some View {
        ConfirmButton(
            title: "Leave this group?", message: "You won't see it any more unless someone adds you back.", action: "Leave group",
            run: { try await Api.raw("DELETE", "channels/\(channel.id)/members/\(Store.shared.me?.id ?? "")") },
            label: { Text("Leave group") }
        )
    }
}

private struct EditGroup: View {
    var channel: Channel
    @State private var name: String
    @State private var action = Action()

    init(channel: Channel) {
        self.channel = channel
        _name = State(initialValue: channel.name)
    }

    var body: some View {
        Form {
            Section {
                ImageField(path: "channels/\(channel.id)", field: "iconFileId", hasImage: channel.iconUrl != nil) { DmPicture(channel: channel, size: 72) }
            }
            Section {
                TextField(Store.shared.others(channel).map(Store.shared.name).joined(separator: ", "), text: $name)
                SubmitButton("Save", action, disabled: name == channel.name) {
                    action.run {
                        try await Api.raw("PATCH", "channels/\(channel.id)", ["name": name])
                        Store.shared.sheet = nil
                    }
                }
            } header: {
                Text("Group name")
            } footer: {
                Text("Leave it empty to use everyone's names.")
            }
            Section("People") {
                ForEach(Store.shared.others(channel).compactMap { Store.shared.users[$0] }) { user in
                    PersonRow(user: user) {
                        ConfirmButton(
                            title: "Remove \(user.displayName)?", message: "They won't see this group any more. Anyone in it can add them back.", action: "Remove",
                            run: { try await Api.raw("DELETE", "channels/\(channel.id)/members/\(user.id)") },
                            label: { Text("Remove") }
                        )
                        .buttonStyle(.borderless)
                    }
                }
                Button("Add people", systemImage: "person.badge.plus") { Store.shared.sheet = .addPeople(channel.id) }
            }
            LeaveGroup(channel: channel)
        }
        .titled("Edit group")
        .presentationDetents([.medium, .large])
    }
}

private struct EditChannel: View {
    var channel: Channel
    @State private var name: String
    @State private var topic: String
    @State private var action = Action()

    init(channel: Channel) {
        self.channel = channel
        _name = State(initialValue: channel.name)
        _topic = State(initialValue: channel.topic)
    }

    var body: some View {
        Form {
            Section("Name") { TextField("Name", text: $name) }
            if channel.type == .text { Section("Topic") { TextField("What this channel is for", text: $topic, axis: .vertical) } }
            SubmitButton("Save", action, disabled: name.isEmpty) {
                action.run {
                    var body: [String: Any] = ["name": name]
                    if channel.type == .text { body["topic"] = topic }
                    try await Api.raw("PATCH", "channels/\(channel.id)", body)
                    Store.shared.sheet = nil
                }
            }
            ConfirmButton(
                title: "Delete \(channel.name)?",
                message: channel.type == .text ? "Every message and file in it will be gone for good." : "Anyone in it will be disconnected.",
                action: "Delete channel",
                run: {
                    try await Api.raw("DELETE", "channels/\(channel.id)")
                    Store.shared.sheet = nil
                },
                label: { Text("Delete channel") }
            )
        }
        .titled("Edit channel")
    }
}

func inviteLink(_ code: String) -> String { "\(Session.server)/app/#/invite/\(code)" }

struct InviteForm: View {
    var server: Server
    var made: () -> Void = {}
    @State private var days = 7
    @State private var uses = 10
    @State private var invite: Invite?
    @State private var action = Action()

    var body: some View {
        if let invite {
            Section {
                Text(inviteLink(invite.code)).font(.footnote.monospaced()).textSelection(.enabled)
                Button("Copy link", systemImage: "doc.on.doc") { copy(inviteLink(invite.code), "Invite link copied") }
                if let url = URL(string: inviteLink(invite.code)) { ShareLink("Share link", item: url) }
            } footer: {
                Text("Anyone with this link can make an account and join.")
            }
        } else {
            Section {
                Picker("Expires", selection: $days) {
                    Text("In a day").tag(1)
                    Text("In a week").tag(7)
                    Text("In a month").tag(30)
                    Text("Never").tag(0)
                }
                Picker("Can be used", selection: $uses) {
                    Text("Once").tag(1)
                    Text("10 times").tag(10)
                    Text("Any number of times").tag(0)
                }
                SubmitButton("Create invite link", action) {
                    action.run {
                        invite = try await Api.call("POST", "servers/\(server.id)/invites", [
                            "days": days == 0 ? NSNull() : days as Any,
                            "maxUses": uses == 0 ? NSNull() : uses as Any,
                        ])
                        made()
                    }
                }
            }
        }
    }
}

/** The banner, with the picture over its edge and the status in a thought bubble beside it. */
private struct ProfileTop: View {
    var user: User

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let banner = Store.shared.media(user.bannerUrl) { BannerImage(url: banner) } else { Color.go.opacity(0.22).frame(height: 84) }
            HStack(alignment: .bottom, spacing: 14) {
                Avatar(user: user, size: 86, presence: true)
                    .padding(5)
                    .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 35, style: .continuous))
                if !user.statusText.isEmpty { bubble.padding(.bottom, 10) }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .padding(.top, -50)
        }
    }

    private var bubble: some View {
        EmojiText(user.statusText)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 15)
            .padding(.vertical, 9)
            .background(Color.field, in: RoundedRectangle(cornerRadius: 19))
            .background(alignment: .topLeading) { Circle().fill(Color.field).frame(width: 20, height: 20).offset(x: 14, y: -8) }
            .background(alignment: .topLeading) { Circle().fill(Color.field).frame(width: 9, height: 9).offset(x: 1, y: -17) }
            .accessibilityLabel("Status: \(user.statusText)")
    }
}

private enum ProfileTab: String, CaseIterable {
    case about = "About", friends = "Friends", servers = "Servers", groups = "Groups"
}

/** What you have in common with someone, one kind at a time. */
private struct Mutual: View {
    var user: User
    var tab: ProfileTab
    var friends: [User]?
    var error: String?
    @State private var store = Store.shared

    var body: some View {
        switch tab {
        case .about: EmptyView()
        case .friends:
            Section {
                if let people = friends {
                    ForEach(people) { person in
                        Button { store.sheet = .profile(person.id) } label: { PersonRow(user: person, note: "@\(person.username)") {} }
                    }
                    empty(people.isEmpty)
                } else if let error {
                    ErrorText(error)
                } else {
                    ProgressView()
                }
            } header: { Text("Mutual friends") }
        case .servers:
            let servers = store.servers.filter { $0.members.contains { $0.userId == user.id } }
            Section("Mutual servers") {
                ForEach(servers) { server in
                    Button { Task { await showServer(server.id) } } label: { row(server.id, server.name, server.iconUrl, "\(server.members.count) members") }
                }
                empty(servers.isEmpty)
            }
        case .groups:
            let groups = store.dms.filter { $0.isGroup && ($0.memberIds ?? []).contains(user.id) }
            Section("Mutual groups") {
                ForEach(groups) { group in
                    Button { store.open(group.id) } label: { row(group.id, store.title(group), group.iconUrl, "\((group.memberIds ?? []).count) people") }
                }
                empty(groups.isEmpty)
            }
        }
    }

    @ViewBuilder private func empty(_ yes: Bool) -> some View {
        if yes { Text("No mutual \(tab.rawValue.lowercased())").foregroundStyle(Color.soft) }
    }

    private func row(_ id: String, _ name: String, _ url: String?, _ note: String) -> some View {
        HStack(spacing: 12) {
            Picture(id: id, name: name, url: url, size: 38)
            VStack(alignment: .leading, spacing: 1) {
                Text(name).font(.bro(.body, .medium)).foregroundStyle(Color.ink).lineLimit(1)
                Text(note).font(.bro(.footnote)).foregroundStyle(Color.soft)
            }
        }
    }
}

/** Something only you can see about someone. */
private struct NoteSection: View {
    var userId: String
    private struct Saved: Decodable { var note: String }
    @State private var saved: String?
    @State private var note = ""
    @State private var action = Action()

    var body: some View {
        Section {
            TextField("Add a note", text: $note, axis: .vertical).lineLimit(1...6).disabled(saved == nil)
            if let saved, note.trimmingCharacters(in: .whitespacesAndNewlines) != saved {
                Button("Save note") {
                    action.run { show(try await Api.call("PUT", "notes/\(userId)", ["note": String(note.prefix(1000))])) }
                }
                .disabled(action.busy)
            }
            ErrorText(action.error)
        } header: {
            Text("Note")
        } footer: {
            Text("Only you see this.")
        }
        .task { if saved == nil { action.run { show(try await Api.call("GET", "notes/\(userId)")) } } }
    }

    private func show(_ got: Saved) {
        saved = got.note
        note = got.note
    }
}

private struct ProfileView: View {
    var user: User
    @State private var store = Store.shared
    @State private var action = Action()
    @State private var nickname: String
    @State private var naming = Action()
    @State private var tab = ProfileTab.about
    @State private var mutual: [String]?
    @State private var loading = Action()

    init(user: User) {
        self.user = user
        _nickname = State(initialValue: user.realName == nil ? "" : user.displayName)
    }

    var body: some View {
        let mine = user.id == store.me?.id
        let shared = store.servers.filter { $0.members.contains { $0.userId == user.id } }
        let friend = store.friends.first { $0.userId == user.id }?.state
        let friends = mutual?.compactMap { store.users[$0] }
        Form {
            Section {
                ProfileTop(user: user).listRowInsets(EdgeInsets()).listRowSeparator(.hidden)
                VStack(alignment: .leading, spacing: 3) {
                    HStack { Text(user.displayName).font(.bro(.title3, .bold)); if user.isBot { Tag("Bot") } }
                    Text([user.realName, user.username, user.pronouns].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " • ")).foregroundStyle(Color.soft)
                    Text(user.disabled ? "Account turned off" : store.status(user.id).label).font(.bro(.footnote)).foregroundStyle(Color.soft)
                }
                .listRowSeparator(.hidden)
                if !mine && (friends?.isEmpty == false || !shared.isEmpty) { mutualLine(friends ?? [], shared.count).listRowSeparator(.hidden) }
                actions(mine: mine, friend: friend).listRowSeparator(.hidden)
                if let error = action.error { ErrorText(error).listRowSeparator(.hidden) }
                if !mine { tabs.listRowInsets(EdgeInsets()).listRowSeparator(.hidden) }
                if tab == .about {
                    if !user.bio.isEmpty {
                        VStack(alignment: .leading, spacing: 5) {
                            Text("Bio").font(.bro(.subheadline, .semibold))
                            EmojiText(user.bio)
                        }
                        .listRowSeparator(.hidden)
                    }
                    if let owner = user.botOwnerId { Text("Made by \(store.name(owner))").foregroundStyle(Color.soft) }
                }
            }
            Mutual(user: user, tab: tab, friends: friends, error: loading.error)
            if tab == .about { about(mine: mine, friend: friend) }
            Section {
                if friend == .friend || (friend != nil && user.disabled) {
                    Button(friend == .friend ? "Remove friend" : "Remove request", systemImage: "person.badge.minus") {
                        action.run { try await store.removeFriend(user.id) }
                    }
                }
                if user.isBot && user.botOwnerId == store.me?.id {
                    ForEach(store.servers.filter { s in store.canManage(s.id) && !shared.contains { $0.id == s.id } }) { s in
                        Button("Add to \(s.name)", systemImage: "plus") {
                            action.run { try await Api.raw("POST", "servers/\(s.id)/bots", ["botId": user.id]) }
                        }
                    }
                }
            }
        }
        .task(id: user.id) {
            guard !mine && !user.isBot else { return }
            loading.run { mutual = try await Api.call("GET", "friends/\(user.id)/mutual") }
        }
        .titled("Profile")
        .presentationDetents([.fraction(0.8), .large])
    }

    @ViewBuilder private func about(mine: Bool, friend: FriendState?) -> some View {
        if !user.commands.isEmpty {
            Section("Commands") {
                ForEach(user.commands, id: \.name) { c in
                    VStack(alignment: .leading) {
                        Text("/\(c.name) \(c.usage)").font(.callout.monospaced())
                        Text(c.description).font(.bro(.footnote)).foregroundStyle(Color.soft)
                    }
                }
            }
        }
        if friend == .friend {
            Section {
                TextField(user.realName ?? user.displayName, text: $nickname)
                    .autocorrectionDisabled()
                    .onSubmit(saveNickname)
                let current = user.realName == nil ? "" : user.displayName
                if nickname.trimmingCharacters(in: .whitespaces) != current {
                    Button("Save nickname", action: saveNickname).disabled(naming.busy)
                }
                ErrorText(naming.error)
            } header: {
                Text("Nickname")
            } footer: {
                Text("Only you see this. Leave it empty to use their own name.")
            }
        }
        if !mine { NoteSection(userId: user.id).id(user.id) }
        if !mine && !user.isBot {
            Section("Call volume") {
                Slider(value: Binding(
                    get: { store.prefs.volumes[user.id] ?? 1 },
                    set: {
                        store.prefs.volumes[user.id] = $0
                        Voice.shared.applyOutput()
                    }
                ), in: 0...1)
            }
        }
    }

    private func saveNickname() {
        nickname = String(nickname.trimmingCharacters(in: .whitespaces).prefix(32))
        naming.run { try await store.nameFriend(user.id, nickname) }
    }

    private func mutualLine(_ friends: [User], _ servers: Int) -> some View {
        HStack(spacing: 8) {
            if !friends.isEmpty {
                Button { tab = .friends } label: {
                    HStack(spacing: 8) {
                        HStack(spacing: -8) {
                            ForEach(friends.prefix(3)) { friend in
                                Avatar(user: friend, size: 24)
                                    .padding(2)
                                    .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                            }
                        }
                        Text("\(friends.count) Mutual Friend\(friends.count == 1 ? "" : "s")")
                    }
                }
            }
            if !friends.isEmpty && servers > 0 { Text("•").accessibilityHidden(true) }
            if servers > 0 {
                Button { tab = .servers } label: { Text("\(servers) Mutual Server\(servers == 1 ? "" : "s")") }
            }
        }
        .buttonStyle(.plain)
        .font(.bro(.subheadline))
        .foregroundStyle(Color.ink)
        .lineLimit(1)
        .minimumScaleFactor(0.75)
    }

    private func actions(mine: Bool, friend: FriendState?) -> some View {
        VStack(spacing: 10) {
            if mine {
                wide("Edit profile", "pencil") { store.sheet = .settings }
            } else if !user.disabled {
                HStack(spacing: 10) {
                    wide("Message", "bubble.left.fill") { action.run { try await store.openDm([user.id]) } }
                    wide("Call", "phone.fill") {
                        action.run {
                            try await store.openDm([user.id])
                            if let id = store.channelId { Voice.shared.join(id) }
                        }
                    }
                }
                if !user.isBot && friend != .friend {
                    let waiting = friend == .outgoing
                    wide(waiting ? "Cancel request" : friend == .incoming ? "Accept request" : "Add friend", waiting ? "person.badge.minus" : "person.badge.plus", strong: !waiting) {
                        action.run { if waiting { try await store.removeFriend(user.id) } else { try await store.addFriend(userId: user.id) } }
                    }
                }
            }
        }
        .disabled(action.busy)
    }

    private func wide(_ title: String, _ icon: String, strong: Bool = false, run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Label(title, systemImage: icon)
                .font(.bro(.body, .semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .foregroundStyle(strong ? Color.goInk : Color.ink)
                .frame(maxWidth: .infinity, minHeight: 46)
                .background(strong ? Color.go : Color.ink.opacity(0.08), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var tabs: some View {
        HStack(spacing: 0) {
            ForEach(ProfileTab.allCases.filter { $0 != .friends || !user.isBot }, id: \.self) { t in
                Button { tab = t } label: {
                    Text(t.rawValue)
                        .font(.bro(.subheadline, .semibold))
                        .foregroundStyle(t == tab ? Color.accentText : Color.soft)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .overlay(alignment: .bottom) {
                            if t == tab { Capsule().fill(Color.accentText).frame(height: 3).padding(.horizontal, 10) }
                        }
                        .contentShape(Rectangle())
                }
                .accessibilityAddTraits(t == tab ? .isSelected : [])
            }
        }
        .buttonStyle(.plain)
        .background(alignment: .bottom) { Color.soft.opacity(0.3).frame(height: 1) }
        .padding(.horizontal, 12)
    }
}

/** Starts a conversation, or adds people to a group. */
private struct NewDm: View {
    var group: Channel?
    @State private var store = Store.shared
    @State private var picked: Set<String> = []
    @State private var query = ""
    @State private var action = Action()

    var body: some View {
        let people = store.users.values
            .filter { $0.id != store.me?.id && !$0.disabled && group?.memberIds?.contains($0.id) != true }
            .filter { query.isEmpty || $0.displayName.localizedCaseInsensitiveContains(query) || $0.username.localizedCaseInsensitiveContains(query) }
            .sorted { $0.displayName.localizedCompare($1.displayName) == .orderedAscending }
        List {
            if let error = action.error { ErrorText(error) }
            if group != nil && !people.isEmpty { Text("They'll be able to read earlier messages.").font(.bro(.footnote)).foregroundStyle(Color.soft) }
            if people.isEmpty {
                Text(query.isEmpty ? (group == nil ? "Nobody else has joined yet. Invite someone to your server first." : "Everyone's already here.") : "Nobody matches \"\(query)\".").foregroundStyle(Color.soft)
            }
            ForEach(people) { user in
                Button { if picked.contains(user.id) { picked.remove(user.id) } else { picked.insert(user.id) } } label: {
                    PersonRow(user: user, note: "@\(user.username)") {
                        Image(systemName: picked.contains(user.id) ? "checkmark.circle.fill" : "circle").font(.bro(.title3)).foregroundStyle(picked.contains(user.id) ? Color.go : Color.soft)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(picked.contains(user.id) ? .isSelected : [])
            }
        }
        .searchable(text: $query, prompt: "Find people")
        .titled(group == nil ? "New message" : "Add people")
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(group != nil ? "Add" : picked.count > 1 ? "Start group" : "Message") {
                    action.run {
                        guard let group else { return try await store.openDm(Array(picked)) }
                        try await Api.raw("POST", "channels/\(group.id)/members", ["userIds": Array(picked)])
                        store.sheet = nil
                    }
                }
                    .disabled(picked.isEmpty || action.busy)
            }
        }
    }
}

// MARK: - Messages

/** What you get from holding a picture or file. */
private struct FileOptions: View {
    var attachment: Attachment
    var message: Message

    var body: some View {
        let kind = attachment.isImage ? "image" : attachment.isVideo ? "video" : "file"
        List {
            Button("Copy \(kind) link", systemImage: "link") {
                Store.shared.sheet = nil
                copy(attachment.link ?? Store.shared.link(attachment.url), "Link copied")
            }
            if let gif = Store.shared.favorite(from: attachment) {
                let on = Store.shared.isFavorite(gif)
                Button(on ? "Remove from favorites" : "Add to favorites", systemImage: on ? "star.slash" : "star") {
                    Store.shared.sheet = nil
                    Store.shared.favorite(gif, !on)
                }
            }
            Button("Message options", systemImage: "ellipsis.circle") { Store.shared.sheet = .message(message) }
        }
        .foregroundStyle(Color.ink)
        .titled(attachment.name)
        .presentationDetents([.height(280), .medium])
    }
}

private struct MessageOptions: View {
    var message: Message
    @State private var store = Store.shared

    var body: some View {
        let mine = message.authorId == store.me?.id
        let serverId = store.channel(message.channelId)?.serverId
        let manage = store.canManage(serverId)
        let path = "channels/\(message.channelId)/messages/\(message.id)"
        List {
            HStack {
                ForEach(Array(Emoji.recent.prefix(5)), id: \.self) { emoji in
                    Button {
                        Emoji.used(emoji)
                        store.react(message, emoji)
                        store.sheet = nil
                    } label: { EmojiView(emoji: emoji, size: 28).frame(maxWidth: .infinity, minHeight: 44) }
                }
                Button { store.sheet = .react(message) } label: { Image(systemName: "face.smiling").font(.bro(.title2)).frame(maxWidth: .infinity, minHeight: 44) }
                    .accessibilityLabel("More reactions")
            }
            .buttonStyle(.borderless)
            Section {
                option("Reply", "arrowshape.turn.up.left") { store.replyingTo[message.channelId] = message }
                if message.system == nil && (manage || serverId == nil) {
                    option(message.pinned ? "Unpin message" : "Pin message", message.pinned ? "pin.slash" : "pin") {
                        attempt { try await Api.raw(message.pinned ? "DELETE" : "PUT", "\(path)/pin", message.pinned ? nil : [:]) }
                    }
                }
                let links = Array(Markdown.links(message.content).prefix(3))
                ForEach(links, id: \.self) { link in
                    option(links.count > 1 ? "Copy \(link)" : "Copy link", "link") { copy(link, "Link copied") }
                        .lineLimit(1)
                }
                if !message.content.isEmpty { option("Copy text", "doc.on.doc") { copy(message.content, "Message copied") } }
                if message.system == nil {
                    Button("Forward", systemImage: "arrowshape.turn.up.right") { store.sheet = .forward(message) }
                }
                if mine && message.system == nil && message.forwarded == nil { option("Edit", "pencil") { store.editing = message } }
                option("Copy ID", "number") { copy(String(message.id), "Message ID copied") }
                if mine || manage {
                    ConfirmButton(
                        title: "Delete this message?",
                        message: message.attachments.contains { !$0.url.hasPrefix("/api/") }
                            ? "It'll be gone for everyone here. The image itself may stay on the image host for anyone who has its link."
                            : "It'll be gone for everyone.",
                        action: "Delete message",
                        run: {
                            try await Api.raw("DELETE", path)
                            store.sheet = nil
                        },
                        label: { Label("Delete", systemImage: "trash").foregroundStyle(Color.dangerText) }
                    )
                }
            }
        }
        .foregroundStyle(Color.ink)
        .titled("Message")
        .presentationDetents([.medium, .large])
    }

    private func option(_ label: String, _ icon: String, run: @escaping () -> Void) -> some View {
        Button(label, systemImage: icon) {
            store.sheet = nil
            run()
        }
    }
}

private struct FoundRow: View {
    var message: Message
    var body: some View {
        let store = Store.shared
        let channel = store.channel(message.channelId)
        let text = Markdown.plain(message.content)
        Button { store.open(message.channelId, jumpTo: message.id) } label: {
            HStack(alignment: .top, spacing: 10) {
                AuthorPicture(message: message, size: 34)
                VStack(alignment: .leading, spacing: 2) {
                    HStack {
                        AuthorName(message: message)
                        Spacer()
                        Text(message.date.formatted(.dateTime.month().day().hour().minute())).font(.bro(.caption1)).foregroundStyle(Color.soft)
                    }
                    Text(text.isEmpty ? (message.attachments.first?.name ?? message.embeds.first?.title ?? "") : text).lineLimit(3)
                    if let channel { Text(channel.type == .dm ? store.title(channel) : "#\(channel.name)").font(.bro(.caption1)).foregroundStyle(Color.soft) }
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

private struct Pins: View {
    var channelId: String
    @State private var items: [Message]?
    @State private var error: String?

    var body: some View {
        List {
            if let error { ErrorText(error) } else if let items {
                if items.isEmpty { Text("Nothing pinned here yet. Pin a message from its menu to keep it handy.").foregroundStyle(Color.soft) }
                ForEach(items) { FoundRow(message: $0) }
            } else {
                ProgressView()
            }
        }
        .titled("Pinned messages")
        .task {
            do { items = try await Api.get("channels/\(channelId)/pins") } catch { self.error = errorText(error) }
        }
    }
}

private struct SearchView: View {
    var channelId: String?
    @State private var query = ""
    @State private var here = false
    @State private var items: [Message]?
    @State private var error: String?

    var body: some View {
        List {
            Toggle("Only this conversation", isOn: $here)
            if let error { ErrorText(error) }
            if let items {
                if items.isEmpty { Text("No messages match \"\(query)\".").foregroundStyle(Color.soft) }
                ForEach(items) { FoundRow(message: $0) }
            }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search messages")
        .titled("Search")
        .task(id: "\(query)|\(here)") {
            error = nil
            let q = query.trimmingCharacters(in: .whitespaces)
            guard !q.isEmpty else { return items = nil }
            try? await Task.sleep(for: .milliseconds(250))
            if Task.isCancelled { return }
            var path = "search?q=\(escaped(q))"
            if here, let channelId {
                path += "&channelId=\(channelId)"
            } else if let server = Store.shared.channel(channelId)?.serverId {
                path += "&serverId=\(server)"
            }
            do {
                let found: [Message] = try await Api.get(path)
                items = found
            } catch is CancellationError {
            } catch {
                self.error = errorText(error)
            }
        }
    }
}

/** Everyone in a server or conversation. */
private struct MembersView: View {
    var id: String
    @State private var store = Store.shared

    var body: some View {
        let channel = store.channel(id)
        let server = store.server(id) ?? store.server(channel?.serverId)
        let ids = server?.members.map(\.userId) ?? channel?.memberIds ?? []
        let people = ids.compactMap { store.users[$0] }.sorted { $0.displayName.localizedCompare($1.displayName) == .orderedAscending }
        List {
            group("Here now", people.filter { store.presence[$0.id] != nil }, server)
            group("Offline", people.filter { store.presence[$0.id] == nil }, server)
        }
        .titled("People")
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder private func group(_ title: String, _ people: [User], _ server: Server?) -> some View {
        if !people.isEmpty {
            Section("\(title) (\(people.count))") {
                ForEach(people) { user in
                    let role = server?.members.first { $0.userId == user.id }?.role
                    Button { store.sheet = .profile(user.id) } label: {
                        PersonRow(user: user, note: user.statusText) {
                            if let role, role > .member { Text(role.label).font(.bro(.caption1)).foregroundStyle(Color.soft) }
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}

/** The wide picture at the top of a profile. */
struct BannerImage: View {
    var url: URL
    var body: some View {
        Color.field
            .aspectRatio(3, contentMode: .fit)
            .overlay { RemoteImage(url: url) { _ in Color.clear } }
            .clipped()
            .accessibilityHidden(true)
    }
}

/** Changes a profile, bot or server picture. */
struct ImageField<Current: View>: View {
    var path: String
    var field: String
    var hasImage: Bool
    var what = "picture"
    @ViewBuilder var current: () -> Current
    @State private var picked: PhotosPickerItem?
    @State private var cropping: Cropping?
    @State private var action = Action()

    private func save(_ file: PickedFile) async throws {
        let uploaded = try await Api.upload(file)
        try await Api.raw("PATCH", path, [field: uploaded.id])
    }

    var body: some View {
        HStack(spacing: 14) {
            current()
            VStack(alignment: .leading, spacing: 8) {
                PhotosPicker(selection: $picked, matching: .images, preferredItemEncoding: .compatible) { Text(action.busy ? "Uploading" : hasImage || what == "picture" ? "Change \(what)" : "Add \(what)") }
                if hasImage {
                    Button("Remove", role: .destructive) { action.run { try await Api.raw("PATCH", path, [field: NSNull()]) } }
                }
                ErrorText(action.error)
            }
            .buttonStyle(.borderless)
            .disabled(action.busy)
        }
        .onChange(of: picked) { _, item in
            guard let item else { return }
            picked = nil
            action.run {
                guard let media = try await item.loadTransferable(type: PickedMedia.self) else { throw ApiError(status: 0, message: "Couldn't read that picture") }
                guard Files.canCrop(media.url) else { return try await save(Files.prepare(media.url)) }
                // iOS can't open this until the photo picker has finished closing.
                try await Task.sleep(for: .milliseconds(600))
                cropping = Cropping(url: media.url)
            }
        }
        .fullScreenCover(item: $cropping) { picture in
            CropView(url: picture.url, shape: what == "banner" ? CGSize(width: 960, height: 320) : CGSize(width: 256, height: 256)) { file, _ in
                action.run { try await save(file) }
            }
        }
    }
}

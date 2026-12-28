import SwiftUI

/** Servers down the side, and the current one's channels next to them. */
struct HomeView: View {
    @State private var store = Store.shared

    var body: some View {
        VStack(spacing: 0) {
            if !store.online { OfflineBar() }
            HStack(spacing: 0) {
                ServerRail()
                Group {
                    if let server = store.server(store.serverId) { ServerPane(server: server) } else { DmPane() }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color.side)
            }
            VoiceBar()
            MeBar()
        }
        .background(Color.rail)
    }
}

struct OfflineBar: View {
    var body: some View {
        Text("Reconnecting")
            .font(.bro(.footnote, .semibold))
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 5)
            .background(Color.danger)
    }
}

private struct ServerRail: View {
    @State private var store = Store.shared

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                item(on: store.serverId == nil, unread: false, badge: store.dms.reduce(store.friendRequests) { $0 + store.mentions($1) }, label: "Direct messages") {
                    store.selectServer(nil)
                } content: {
                    Image(systemName: "bubble.left.fill")
                        .font(.bro(size: 20))
                        .foregroundStyle(Color.goInk)
                        .frame(width: 48, height: 48)
                        .background(Color.go, in: RoundedRectangle(cornerRadius: 17, style: .continuous))
                }
                Divider().frame(width: 30)
                ForEach(store.servers) { server in
                    let text = server.channels.filter { $0.type == .text }
                    item(on: store.serverId == server.id, unread: text.contains { store.isUnread($0) }, badge: text.reduce(0) { $0 + store.mentions($1) }, label: server.name) {
                        store.selectServer(server.id)
                    } content: {
                        Picture(id: server.id, name: server.name, url: server.iconUrl, size: 48)
                    }
                }
                item(on: false, unread: false, badge: 0, label: "Add a server") {
                    store.sheet = .addServer
                } content: {
                    Image(systemName: "plus")
                        .font(.bro(size: 19, .semibold))
                        .frame(width: 48, height: 48)
                        .background(Color.field, in: RoundedRectangle(cornerRadius: 17, style: .continuous))
                }
            }
            .padding(.vertical, 10)
        }
        .scrollIndicators(.hidden)
        .frame(width: 70)
    }

    private func item<Content: View>(on: Bool, unread: Bool, badge: Int, label: String, run: @escaping () -> Void, @ViewBuilder content: () -> Content) -> some View {
        Button(action: run) {
            content()
                .overlay(alignment: .bottomTrailing) { Badge(count: badge).offset(x: 5, y: 4) }
                .frame(width: 70)
                .overlay(alignment: .leading) {
                    Capsule()
                        .fill(Color.ink)
                        .frame(width: 4, height: on ? 34 : 8)
                        .opacity(on || unread ? 1 : 0)
                        .offset(x: -1)
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

private struct ServerPane: View {
    var server: Server
    @State private var store = Store.shared
    @State private var leaving = false

    var body: some View {
        let manage = store.canManage(server.id)
        VStack(spacing: 0) {
            Menu {
                if manage {
                    Button("Invite people", systemImage: "person.badge.plus") { store.sheet = .invite(server.id) }
                    Button("Server settings", systemImage: "gearshape") { store.sheet = .serverSettings(server.id) }
                    Button("Create channel", systemImage: "plus") { store.sheet = .createChannel(server.id, .text) }
                }
                Button("People", systemImage: "person.2") { store.sheet = .members(server.id) }
                if store.role(server.id) != .owner {
                    Button("Leave server", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) { leaving = true }
                }
            } label: {
                HStack {
                    Text(server.name).font(.bro(.title3, .bold)).lineLimit(1)
                    Image(systemName: "chevron.down").font(.bro(.footnote, .bold))
                    Spacer()
                }
                .foregroundStyle(Color.ink)
                .padding(.horizontal, 16)
                .frame(height: 54)
                .contentShape(Rectangle())
            }
            .alert("Leave \(server.name)?", isPresented: $leaving) {
                Button("Leave server", role: .destructive) { attempt { try await Api.raw("POST", "servers/\(server.id)/leave", [:]) } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("You'll need a new invite to come back.")
            }
            Divider()
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    group("Text", .text, manage)
                    group("Voice", .voice, manage)
                    if manage && server.members.count < 2 {
                        Nudge(icon: "person.badge.plus", title: "It's just you in here", text: "Send someone an invite link") { store.sheet = .invite(server.id) }
                    }
                }
                .padding(.horizontal, 8)
                .padding(.bottom, 16)
            }
        }
    }

    @ViewBuilder private func group(_ title: String, _ type: ChannelType, _ manage: Bool) -> some View {
        HStack {
            Text(title).font(.bro(.footnote, .semibold)).foregroundStyle(Color.soft)
            Spacer()
            if manage {
                Button { store.sheet = .createChannel(server.id, type) } label: {
                    Image(systemName: "plus").font(.bro(.footnote, .bold)).frame(width: 36, height: 30)
                }
                .foregroundStyle(Color.soft)
                .accessibilityLabel("Create \(title.lowercased()) channel")
            }
        }
        .padding(.leading, 8)
        .padding(.top, 12)
        ForEach(server.channels.filter { $0.type == type }) { ChannelRow(channel: $0, manage: manage) }
    }
}

private struct ChannelRow: View {
    var channel: Channel
    var manage: Bool
    @State private var store = Store.shared
    @State private var voice = Voice.shared

    var body: some View {
        let unread = channel.type == .text && store.isUnread(channel)
        Button {
            store.open(channel.id)
            if channel.type == .voice { voice.join(channel.id) }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: channel.type == .voice ? "speaker.wave.2.fill" : "number").frame(width: 22).foregroundStyle(Color.soft)
                Text(channel.name).font(.bro(.body, unread ? .bold : .regular)).foregroundStyle(unread ? Color.ink : Color.soft).lineLimit(1)
                Spacer()
                Badge(count: store.mentions(channel))
            }
            .padding(.horizontal, 8)
            .frame(height: 42)
            .background(store.channelId == channel.id ? Color.field : .clear, in: RoundedRectangle(cornerRadius: 9))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu {
            if manage { Button("Edit channel", systemImage: "pencil") { store.sheet = .editChannel(channel.id) } }
        }
        if channel.type == .voice {
            ForEach(store.voice.filter { $0.channelId == channel.id }) { v in
                Button { store.sheet = .profile(v.userId) } label: {
                    HStack(spacing: 8) {
                        Avatar(user: store.users[v.userId], size: 26)
                            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.go, lineWidth: voice.speaking.contains(v.connId) ? 2 : 0))
                        Text(store.name(v.userId)).font(.bro(.subheadline)).foregroundStyle(Color.ink).lineLimit(1)
                        Spacer()
                        VoiceIcons(v: v)
                    }
                    .padding(.leading, 40)
                    .padding(.trailing, 10)
                    .frame(height: 34)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }
}

struct VoiceIcons: View {
    var v: VoiceState
    var body: some View {
        HStack(spacing: 6) {
            if v.screen { Image(systemName: "rectangle.on.rectangle").accessibilityLabel("Sharing their screen") }
            if v.camera { Image(systemName: "video.fill").accessibilityLabel("Camera on") }
            if v.deafened {
                Headphones(off: true).accessibilityElement(children: .ignore).accessibilityLabel("Deafened")
            } else if v.muted {
                Image(systemName: "mic.slash.fill").accessibilityLabel("Muted")
            }
        }
        .font(.bro(.caption1))
        .foregroundStyle(Color.soft)
    }
}

private struct Nudge: View {
    var icon: String
    var title: String
    var text: String
    var run: () -> Void
    var body: some View {
        Button(action: run) {
            HStack(spacing: 12) {
                Image(systemName: icon).font(.bro(.title3)).foregroundStyle(Color.accentText)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.bro(.body, .semibold)).foregroundStyle(Color.ink)
                    Text(text).font(.bro(.footnote)).foregroundStyle(Color.soft)
                }
                Spacer()
            }
            .padding(14)
            .background(Color.go.opacity(0.13), in: RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .padding(.top, 14)
    }
}

private struct DmPane: View {
    @State private var store = Store.shared

    var body: some View {
        let online = store.people(.friend).filter { store.presence[$0.id] != nil }
        VStack(spacing: 0) {
            HStack {
                Text("Direct messages").font(.bro(.title3, .bold))
                Spacer()
                Button { store.sheet = .newDm } label: { Image(systemName: "square.and.pencil").font(.bro(.title3)).frame(width: 44, height: 44) }
                    .accessibilityLabel("New message")
            }
            .padding(.leading, 16)
            .padding(.trailing, 8)
            .frame(height: 54)
            Divider()
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    Button { store.openFriends() } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "person.2.fill").frame(width: 38).foregroundStyle(Color.accentText)
                            Text("Friends").font(.bro(.body, .semibold)).foregroundStyle(Color.ink)
                            Spacer()
                            Badge(count: store.friendRequests)
                        }
                        .padding(.horizontal, 8)
                        .frame(height: 48)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    if !online.isEmpty { onlineFriends(online) }
                    if store.dms.isEmpty {
                        Nudge(icon: "bubble.left", title: "No conversations yet", text: "Message one person, or start a group") { store.sheet = .newDm }
                    }
                    ForEach(store.dms) { DmRow(channel: $0) }
                }
                .padding(8)
            }
        }
    }

    private func onlineFriends(_ people: [User]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Online").font(.bro(.footnote, .semibold)).foregroundStyle(Color.soft).padding(.leading, 8)
            ScrollView(.horizontal) {
                HStack(spacing: 14) {
                    ForEach(people) { user in
                        Button { attempt { try await store.openDm([user.id]) } } label: {
                            VStack(spacing: 5) {
                                Avatar(user: user, size: 48, presence: true)
                                Text(user.displayName).font(.bro(.caption1)).foregroundStyle(Color.ink).lineLimit(1).frame(width: 60)
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Message \(user.displayName)")
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
            }
            .scrollIndicators(.hidden)
        }
        .padding(.vertical, 8)
    }
}

private struct DmRow: View {
    var channel: Channel
    @State private var store = Store.shared

    var body: some View {
        let unread = store.isUnread(channel)
        let note = store.voice.contains { $0.channelId == channel.id } ? "In a call" : channel.isGroup ? "\((channel.memberIds ?? []).count) people" : store.partner(channel)?.statusText ?? ""
        Button { store.open(channel.id) } label: {
            HStack(spacing: 12) {
                DmPicture(channel: channel, size: 38, presence: true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(store.title(channel)).font(.bro(.body, unread ? .bold : .medium)).foregroundStyle(Color.ink).lineLimit(1)
                    if !note.isEmpty { Text(note).font(.bro(.footnote)).foregroundStyle(Color.soft).lineLimit(1) }
                }
                Spacer()
                Badge(count: store.mentions(channel))
            }
            .padding(.horizontal, 8)
            .frame(height: 54)
            .background(store.channelId == channel.id ? Color.field : .clear, in: RoundedRectangle(cornerRadius: 9))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

struct VoiceBar: View {
    @State private var store = Store.shared
    @State private var window = CallWindow.shared
    @State private var voice = Voice.shared

    var body: some View {
        if voice.joining || voice.channelId != nil {
            let others = store.voice.filter { $0.channelId == voice.channelId && $0.userId != store.me?.id }
            let waiting = voice.joining || others.contains { voice.connected[$0.connId] != true }
            let channel = store.channel(voice.channelId)
            HStack(spacing: 4) {
                Button { if let channel { store.open(channel.id) } } label: {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(voice.joining ? "Joining" : waiting ? "Connecting" : "In call")
                            .font(.bro(.subheadline, .bold))
                            .foregroundStyle(waiting ? Color.orange : Color.accentText)
                        if let channel { Text(store.title(channel)).font(.bro(.footnote)).foregroundStyle(Color.soft).lineLimit(1) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                Button { voice.toggleMute() } label: {
                    Image(systemName: voice.muted || voice.deafened ? "mic.slash.fill" : "mic.fill").frame(width: 44, height: 44)
                }
                .foregroundStyle(voice.muted || voice.deafened ? Color.dangerText : Color.ink)
                .accessibilityLabel(voice.muted || voice.deafened ? "Unmute" : "Mute")
                if voice.channelId != nil && window.place == .chat {
                    Button { window.popOut() } label: { Image(systemName: "pip.enter").frame(width: 44, height: 44) }
                        .foregroundStyle(Color.ink)
                        .accessibilityLabel("Pop out")
                }
                Button { voice.leave() } label: {
                    Image(systemName: "phone.down.fill").foregroundStyle(.white).frame(width: 44, height: 36).background(Color.danger, in: Capsule())
                }
                .accessibilityLabel("Leave call")
            }
            .padding(.leading, 16)
            .padding(.trailing, 12)
            .frame(height: 54)
            .background(Color.field)
        }
    }
}

private struct MeBar: View {
    @State private var store = Store.shared

    var body: some View {
        HStack(spacing: 10) {
            Menu {
                Picker("Status", selection: Binding(get: { store.myStatus }, set: { store.setStatus($0) })) {
                    ForEach([Presence.online, .idle, .dnd, .bro], id: \.self) { Text($0.label).tag($0) }
                }
                Button("Switch account", systemImage: "person.2") { store.sheet = .accounts }
            } label: {
                HStack(spacing: 10) {
                    Avatar(user: store.me, size: 38).overlay(alignment: .bottomTrailing) { StatusDot(status: store.myStatus).offset(x: 3, y: 3) }
                    VStack(alignment: .leading, spacing: 1) {
                        Text(store.me?.displayName ?? "").font(.bro(.body, .semibold)).foregroundStyle(Color.ink).lineLimit(1)
                        Text(store.me.flatMap { $0.statusText.isEmpty ? nil : $0.statusText } ?? store.myStatus.label)
                            .font(.bro(.footnote)).foregroundStyle(Color.soft).lineLimit(1)
                    }
                }
            }
            Spacer()
            Button { store.sheet = .settings } label: { Image(systemName: "gearshape.fill").font(.bro(.title3)).frame(width: 44, height: 44) }
                .foregroundStyle(Color.soft)
                .accessibilityLabel("Settings")
        }
        .padding(.horizontal, 14)
        .frame(height: 60)
    }
}

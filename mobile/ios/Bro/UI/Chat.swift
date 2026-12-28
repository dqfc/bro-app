import SwiftUI

struct ChannelScreen: View {
    var id: String
    @State private var store = Store.shared
    @State private var voice = Voice.shared
    @State private var width: CGFloat = 375
    @State private var height: CGFloat = 700

    var body: some View {
        if let channel = store.channel(id) {
            let people = store.voice.filter { $0.channelId == id }
            VStack(spacing: 0) {
                Divider()
                if !store.online { OfflineBar() }
                if voice.channelId != nil && voice.channelId != id { VoiceBar() }
                if channel.type == .voice {
                    CallView(channel: channel, full: true)
                } else {
                    if channel.type == .dm && (voice.channelId == id || !people.isEmpty) { CallView(channel: channel, full: false, room: height) }
                    MessagesView(channel: channel)
                    Composer(channel: channel)
                }
            }
            .background(Color.page)
            .onGeometryChange(for: CGSize.self) { $0.size } action: {
                width = $0.width
                height = $0.height
            }
            .navigationTitle(store.title(channel))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { tools(channel, busy: !people.isEmpty) }
            .onAppear {
                // Coming back by swiping doesn't go through Store.open.
                store.channelId = id
                store.showing = id
                store.markRead(id)
            }
            .onDisappear { if store.showing == id { store.showing = nil } }
        } else {
            Empty(icon: "questionmark.bubble", title: "This isn't here any more", text: "It may have been deleted.")
        }
    }

    /** Who a direct message is with, and their status. */
    private func person(_ user: User) -> some View {
        Button { store.sheet = .profile(user.id) } label: {
            fitted(id) { HStack(spacing: 10) {
                Avatar(user: user, size: 32, presence: true)
                VStack(alignment: .leading, spacing: 0) {
                    Text(user.displayName).font(.bro(.headline)).foregroundStyle(Color.ink)
                    if !user.statusText.isEmpty { EmojiText(user.statusText, size: 14).font(.bro(.caption1)).foregroundStyle(Color.soft) }
                }
                .lineLimit(1)
            } }
        }
        .accessibilityHint("Opens their profile")
    }

    /** A group's picture and name, which open its settings. */
    private func group(_ channel: Channel) -> some View {
        Button { store.sheet = .editChannel(channel.id) } label: {
            fitted(id) { HStack(spacing: 10) {
                DmPicture(channel: channel, size: 32)
                VStack(alignment: .leading, spacing: 0) {
                    Text(store.title(channel)).font(.bro(.headline)).foregroundStyle(Color.ink)
                    Text("\((channel.memberIds ?? []).count) people").font(.bro(.caption1)).foregroundStyle(Color.soft)
                }
                .lineLimit(1)
            } }
        }
        .accessibilityHint("Edits the group")
    }

    /** The bar would let a long name or status run under the buttons on either side. It only listens to what's inside the button. */
    private func fitted<Title: View>(_ channelId: String, @ViewBuilder _ title: () -> Title) -> some View {
        NoWider(than: max(90, width - (voice.channelId == channelId ? 160 : 210))) { title() }
    }

    @ToolbarContentBuilder private func tools(_ channel: Channel, busy: Bool) -> some ToolbarContent {
        if let user = store.partner(channel) { ToolbarItem(placement: .principal) { person(user) } }
        if channel.isGroup { ToolbarItem(placement: .principal) { group(channel) } }
        ToolbarItemGroup(placement: .topBarTrailing) {
            if channel.type == .dm && voice.channelId != id {
                Button(busy ? "Join call" : "Start call", systemImage: "phone.fill") { voice.join(id) }
            }
            Menu {
                if !channel.topic.isEmpty { Section(channel.topic) {} }
                Button("Search", systemImage: "magnifyingglass") { store.sheet = .search(id) }
                if channel.type != .voice { Button("Pinned messages", systemImage: "pin") { store.sheet = .pins(id) } }
                Button("People", systemImage: "person.2") { store.sheet = .members(id) }
                if channel.isGroup {
                    Button("Add people", systemImage: "person.badge.plus") { store.sheet = .addPeople(id) }
                    Button("Edit group", systemImage: "pencil") { store.sheet = .editChannel(id) }
                }
                if store.canManage(channel.serverId) { Button("Edit channel", systemImage: "pencil") { store.sheet = .editChannel(id) } }
            } label: {
                Image(systemName: "ellipsis.circle").accessibilityLabel("More")
            }
        }
    }
}

/** As wide as what's in it, up to a limit. */
private struct NoWider: Layout {
    var than: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(ProposedViewSize(width: min(than, proposal.width ?? than), height: proposal.height)) ?? .zero
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

/**
 The messages. The list is drawn upside down, and each row is turned back up.
 That way the newest message is the start of the list, so it stays put when
 older ones load, and new ones arrive in view.
 */
private struct MessagesView: View {
    var channel: Channel
    @State private var store = Store.shared
    @State private var failed: String?
    @State private var away = false
    @State private var flash: Int?
    /** Where you'd read up to when you opened the channel. */
    @State private var newFrom: Int?

    private struct Item: Identifiable {
        var message: Message
        var head: Bool
        var day: Bool
        var isNew: Bool
        var id: Int { message.id }
    }

    var body: some View {
        let list = store.messages[channel.id]
        ScrollViewReader { scroll in
            ZStack {
                if let list {
                    messages(list, scroll)
                } else if let failed {
                    VStack(spacing: 12) {
                        Text(failed).foregroundStyle(Color.soft)
                        Button("Try again") { load(scroll) }.buttonStyle(.bordered)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .overlay(alignment: .bottom) {
                if away || list?.hasAfter == true {
                    Button("Latest messages", systemImage: "arrow.down") { toLatest(scroll) }
                        .font(.bro(.subheadline, .semibold))
                        .padding(.horizontal, 14)
                        .frame(height: 38)
                        .background(Color.go, in: Capsule())
                        .foregroundStyle(Color.goInk)
                        .buttonStyle(.plain)
                        .padding(.bottom, 10)
                }
            }
            .onAppear {
                let read = store.reads[channel.id]?.lastReadId ?? 0
                if newFrom == nil && channel.lastMessageId > read { newFrom = read }
            }
            .task(id: store.messages[channel.id] == nil) { if store.messages[channel.id] == nil { load(scroll) } }
            .onChange(of: store.jumpTo) { _, id in if id != nil { jump(scroll) } }
        }
    }

    private func messages(_ list: MessageList, _ scroll: ScrollViewProxy) -> some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                Color.clear.frame(height: 8).id("newest")
                    .onAppear { away = false }
                    .onDisappear { away = true }
                if list.hasAfter {
                    ProgressView().padding().upright().id("after-\(list.items.last?.id ?? 0)").onAppear { newer(scroll) }
                }
                ForEach((store.pending[channel.id] ?? []).reversed()) { PendingRow(channelId: channel.id, message: $0).upright() }
                ForEach(items(list)) { item in
                    VStack(spacing: 0) {
                        if item.day { Separator(text: item.message.date.formatted(date: .complete, time: .omitted), color: .soft) }
                        if item.isNew { Separator(text: "New", color: .dangerText) }
                        MessageRow(message: item.message, channel: channel, head: item.head)
                            .background(flash == item.id ? Color.go.opacity(0.25) : .clear)
                    }
                    .upright()
                    .id(item.id)
                }
                if list.hasBefore {
                    ProgressView().padding().upright().id("before-\(list.items.first?.id ?? 0)")
                        .onAppear { attempt { try await store.loadOlder(channel.id) } }
                } else {
                    beginning.upright()
                }
            }
        }
        .scaleEffect(x: 1, y: -1)
        .scrollDismissesKeyboard(.immediately)
        .clipped()
    }

    private var beginning: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(channel.type == .dm ? store.title(channel) : "#\(channel.name)").font(.bro(.title2, .bold))
            Text(channel.type == .dm ? "This is the start of your conversation." : "This is the start of the channel.").foregroundStyle(Color.soft)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .padding(.top, 20)
    }

    /** Newest first. Messages close together from one author share a header. */
    private func items(_ list: MessageList) -> [Item] {
        var out: [Item] = []
        out.reserveCapacity(list.items.count)
        var before: Message?
        for m in list.items {
            let day = before.map { !Calendar.current.isDate($0.date, inSameDayAs: m.date) } ?? true
            let isNew = newFrom.map { from in m.id > from && before != nil && before!.id <= from } ?? false
            let starts = before.map { p in
                p.system != nil || p.authorId != m.authorId || p.webhook?.name != m.webhook?.name || m.createdAt - p.createdAt > 300_000 || m.replyTo != nil || m.replyDeleted
            } ?? true
            out.append(Item(message: m, head: day || isNew || starts, day: day, isNew: isNew))
            before = m
        }
        return out.reversed()
    }

    private func load(_ scroll: ScrollViewProxy) {
        failed = nil
        if store.jumpTo != nil { return jump(scroll) }
        Task {
            do {
                try await store.loadLatest(channel.id)
                if store.isWatching(channel.id) { store.markRead(channel.id) }
            } catch is CancellationError {
            } catch {
                failed = errorText(error)
            }
        }
    }

    private func jump(_ scroll: ScrollViewProxy) {
        guard let id = store.jumpTo else { return }
        Task {
            do {
                if store.messages[channel.id]?.items.contains(where: { $0.id == id }) != true { try await store.loadAround(channel.id, id) }
                store.jumpTo = nil
                // The rows need a moment to exist before they can be scrolled to.
                try await Task.sleep(for: .milliseconds(120))
                scroll.scrollTo(id, anchor: .center)
                withAnimation { flash = id }
                try await Task.sleep(for: .seconds(1.6))
                withAnimation { flash = nil }
            } catch is CancellationError {
            } catch {
                store.jumpTo = nil
                if store.messages[channel.id] == nil { failed = errorText(error) } else { store.say(errorText(error), bad: true) }
            }
        }
    }

    private func newer(_ scroll: ScrollViewProxy) {
        guard let last = store.messages[channel.id]?.items.last?.id else { return }
        attempt {
            try await store.loadNewer(channel.id)
            scroll.scrollTo(last, anchor: .top)
            store.markRead(channel.id)
        }
    }

    private func toLatest(_ scroll: ScrollViewProxy) {
        attempt {
            if store.messages[channel.id]?.hasAfter == true { try await store.loadLatest(channel.id) }
            withAnimation { scroll.scrollTo("newest", anchor: .top) }
            store.markRead(channel.id)
        }
    }
}

private struct Separator: View {
    var text: String
    var color: Color
    var body: some View {
        HStack(spacing: 10) {
            Rectangle().fill(color.opacity(0.35)).frame(height: 1)
            Text(text).font(.bro(.caption1, .semibold)).foregroundStyle(color).fixedSize()
            Rectangle().fill(color.opacity(0.35)).frame(height: 1)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }
}

private extension View {
    func upright() -> some View { scaleEffect(x: 1, y: -1) }
}

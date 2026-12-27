import SwiftUI

/** Sends a copy of a message to other conversations. */
struct ForwardView: View {
    var message: Message
    @State private var store = Store.shared
    @State private var query = ""
    @State private var sending: Set<String> = []
    @State private var sent: Set<String> = []
    @State private var error: String?

    private struct Place: Identifiable {
        var id: String
        var label: String
        var detail: String
        var user: User?
        var channelId: String?
        var dm: Channel?
    }

    private var chats: [Place] {
        store.dms.map { dm in
            let user = store.partner(dm)
            return Place(id: dm.id, label: store.title(dm), detail: user.map { "@\($0.username)" } ?? "Group", user: user, channelId: dm.id, dm: dm)
        }
    }

    private var people: [Place] {
        let direct = Set(store.dms.compactMap { store.partner($0)?.id })
        return store.users.values
            .filter { $0.id != store.me?.id && !$0.disabled && !direct.contains($0.id) }
            .sorted { $0.displayName.localizedCompare($1.displayName) == .orderedAscending }
            .map { Place(id: $0.id, label: $0.displayName, detail: "@\($0.username)", user: $0) }
    }

    private var channels: [Place] {
        store.servers.flatMap { server in
            server.channels.filter { $0.type == .text }.map { Place(id: $0.id, label: $0.name, detail: server.name, channelId: $0.id) }
        }
    }

    var body: some View {
        let text = Markdown.plain(message.content)
        List {
            Section {
                Text(text.isEmpty ? (message.attachments.first?.name ?? message.embeds.first?.title ?? "Message") : text)
                    .lineLimit(3)
                    .foregroundStyle(Color.soft)
                ErrorText(error)
            }
            section("Conversations", chats)
            section("People", people)
            section("Channels", channels)
        }
        .searchable(text: $query, prompt: "Search people and channels")
        .titled("Forward message")
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder private func section(_ title: String, _ all: [Place]) -> some View {
        let list = all.filter { query.isEmpty || $0.label.localizedCaseInsensitiveContains(query) || $0.detail.localizedCaseInsensitiveContains(query) }
        if !list.isEmpty { Section(title) { ForEach(list) { row($0) } } }
    }

    private func row(_ place: Place) -> some View {
        HStack(spacing: 12) {
            if let dm = place.dm {
                DmPicture(channel: dm, size: 36)
            } else if let user = place.user {
                Avatar(user: user, size: 36)
            } else {
                Image(systemName: "number").foregroundStyle(Color.soft).frame(width: 36, height: 36)
            }
            VStack(alignment: .leading, spacing: 1) {
                Text(place.label).font(.bro(.body, .medium)).lineLimit(1)
                Text(place.detail).font(.bro(.footnote)).foregroundStyle(Color.soft).lineLimit(1)
            }
            Spacer(minLength: 4)
            if sent.contains(place.id) {
                Text("Sent").foregroundStyle(Color.soft)
            } else if sending.contains(place.id) {
                ProgressView()
            } else {
                Button("Send") { send(place) }
                    .buttonStyle(.borderedProminent)
                    .tint(.go)
                    .foregroundStyle(Color.goInk)
                    .accessibilityLabel("Send to \(place.label)")
            }
        }
    }

    private func send(_ place: Place) {
        sending.insert(place.id)
        error = nil
        Task {
            do {
                try await store.forward(message, to: place.channelId, or: place.user?.id)
                sent.insert(place.id)
            } catch is CancellationError {
            } catch {
                self.error = errorText(error)
            }
            sending.remove(place.id)
        }
    }
}

/** A message that arrived somewhere you aren't looking. */
struct Banner: Equatable {
    var message: Message
    var title: String
    var text: String
}

struct BannerView: View {
    var banner: Banner
    @State private var offset: CGFloat = 0

    var body: some View {
        HStack(spacing: 12) {
            AuthorPicture(message: banner.message, size: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(banner.title).font(.bro(.subheadline, .semibold)).lineLimit(1)
                Text(banner.text).font(.bro(.subheadline)).foregroundStyle(Color.soft).lineLimit(2).multilineTextAlignment(.leading)
            }
            Spacer(minLength: 0)
        }
        .foregroundStyle(Color.ink)
        .padding(12)
        .frame(maxWidth: 460)
        .background(Color.field, in: RoundedRectangle(cornerRadius: 20))
        .overlay(RoundedRectangle(cornerRadius: 20).stroke(Color.soft.opacity(0.25)))
        .shadow(color: .black.opacity(0.3), radius: 16, y: 6)
        .contentShape(Rectangle())
        .padding(.horizontal, 10)
        .offset(y: min(0, offset))
        // One gesture for both, so a tap that wobbles a little still opens it.
        .gesture(
            DragGesture(minimumDistance: 0)
                .onChanged { offset = $0.translation.height }
                .onEnded { drag in
                    if drag.translation.height < -20 {
                        withAnimation { Store.shared.banner = nil }
                    } else if hypot(drag.translation.width, drag.translation.height) < 30 {
                        Store.shared.open(banner.message.channelId)
                    } else {
                        withAnimation { offset = 0 }
                    }
                }
        )
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { Store.shared.open(banner.message.channelId) }
        .accessibilityHint("Opens the conversation")
    }
}

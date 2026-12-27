import SwiftUI

/** What the direct messages area shows when no conversation is open. */
struct FriendsView: View {
    enum Tab: String, CaseIterable { case online = "Online", all = "All Friends", send = "Send Request" }
    @State private var tab = Tab.online
    @State private var store = Store.shared
    @State private var name = ""
    @State private var action = Action()

    var body: some View {
        let all = store.people(.friend)
        let online = all.filter { store.presence[$0.id] != nil }
        let incoming = store.people(.incoming)
        let outgoing = store.people(.outgoing)
        let shown = tab == .online ? online : all

        List {
            Picker("Friends", selection: $tab) {
                ForEach(Tab.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))

            if tab == .send { sendForm }

            if !incoming.isEmpty {
                Section(incoming.count == 1 ? "Friend request" : "Friend requests") {
                    ForEach(incoming) { user in
                        row(user, "@\(user.username)", presence: false) {
                            answer("xmark", "Decline \(user.displayName)", Color.field, Color.ink) { try await store.removeFriend(user.id) }
                            answer("checkmark", "Accept \(user.displayName)", Color.go, Color.goInk) { try await store.addFriend(userId: user.id) }
                        }
                    }
                }
            }
            if tab == .send {
                if !outgoing.isEmpty {
                    Section("Waiting for an answer") {
                        ForEach(outgoing) { user in
                            row(user, "@\(user.username)", presence: false) {
                                Button("Cancel") { attempt { try await store.removeFriend(user.id) } }.buttonStyle(.bordered)
                            }
                        }
                    }
                }
            } else if !shown.isEmpty {
                Section { ForEach(shown) { friend($0) } }
            } else if !(all.isEmpty && !incoming.isEmpty) {
                nobody(any: !all.isEmpty)
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("Friends")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row<Buttons: View>(_ user: User, _ note: String, presence: Bool = true, @ViewBuilder buttons: @escaping () -> Buttons) -> some View {
        PersonRow(user: user, note: note, presence: presence) { HStack(spacing: 8) { buttons() } }
            .onTapGesture { store.sheet = .profile(user.id) }
    }

    private func answer(_ icon: String, _ label: String, _ back: Color, _ ink: Color, _ run: @escaping @MainActor () async throws -> Void) -> some View {
        Button { attempt(run) } label: {
            Image(systemName: icon).font(.bro(.body, .bold)).foregroundStyle(ink).frame(width: 42, height: 42).background(back, in: Circle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(label)
    }

    private func friend(_ user: User) -> some View {
        row(user, user.statusText.isEmpty ? store.status(user.id).label : user.statusText) {
            if !user.disabled {
                Button { attempt { try await store.openDm([user.id]) } } label: { Image(systemName: "bubble.left.fill").frame(width: 40, height: 40) }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Message \(user.displayName)")
            }
            if tab == .all {
                ConfirmButton(
                    title: "Remove \(user.displayName)?",
                    message: "You can still message each other, and you can send another request later.",
                    action: "Remove friend",
                    run: { try await store.removeFriend(user.id) },
                    label: { Image(systemName: "person.badge.minus").frame(width: 40, height: 40) }
                )
                .buttonStyle(.borderless)
                .accessibilityLabel("Remove \(user.displayName)")
            }
        }
    }

    private var sendForm: some View {
        Section {
            TextField("Their username", text: $name)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .onSubmit(send)
            Button(action: send) {
                HStack {
                    Text("Send Request")
                    if action.busy { ProgressView() }
                }
            }
            .disabled(name.isEmpty || action.busy)
            if action.error != nil { ErrorText(action.error) }
        }
    }

    private func send() {
        action.run {
            let friend: Friend = try await Api.call("POST", "friends", ["username": name])
            let who = store.users[friend.userId]?.displayName ?? name
            store.say(friend.state == .friend ? "You and \(who) are now friends" : "Request sent to \(who)")
            name = ""
        }
    }

    private func nobody(any: Bool) -> some View {
        VStack(spacing: 8) {
            Image(systemName: "person.2").font(.bro(.largeTitle)).foregroundStyle(Color.soft)
            Text(any ? "Nobody's online" : "No friends yet").font(.bro(.headline))
            Text(any ? "Your friends show up here when they're around." : "Send someone a request to get started.")
                .foregroundStyle(Color.soft)
                .multilineTextAlignment(.center)
            if !any { Button("Send Request") { tab = .send }.buttonStyle(.bordered) }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 28)
        .listRowBackground(Color.clear)
    }
}

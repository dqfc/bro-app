import SwiftUI

/** Everyone signed in on this phone, to switch between. */
struct AccountsView: View {
    @State private var store = Store.shared
    @State private var height = PresentationDetent.medium

    var body: some View {
        List {
            Section {
                ForEach(store.accounts) { account in
                    let here = account.id == store.me?.id
                    Button { if here { store.sheet = nil } else { store.login(account.token) } } label: {
                        HStack(spacing: 12) {
                            Picture(id: account.id, name: account.displayName, url: account.avatarUrl, size: 40).accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(account.displayName).font(.bro(.body, .medium)).foregroundStyle(Color.ink).lineLimit(1)
                                Text("@\(account.username)").font(.bro(.footnote)).foregroundStyle(Color.soft).lineLimit(1)
                            }
                            Spacer(minLength: 0)
                            if here { Image(systemName: "checkmark").foregroundStyle(Color.accentText).accessibilityLabel("In use") }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
                NavigationLink { AddAccount().onAppear { height = .large } } label: { Label("Add an account", systemImage: "plus") }
            } footer: {
                Text("You stay logged in to all of these on this phone. Notifications come from the one you're using.")
            }
        }
        .titled("Switch account")
        .presentationDetents([.medium, .large], selection: $height)
    }
}

private struct AddAccount: View {
    @State private var create = true
    @State private var username = ""
    @State private var displayName = ""
    @State private var password = ""
    @State private var action = Action()

    private func submit() {
        action.run {
            var body: [String: Any] = ["username": username, "password": password]
            if create { body["displayName"] = displayName }
            try await enter(create ? "auth/register" : "auth/login", body)
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Picker("Which kind of account", selection: $create) {
                    Text("Create new").tag(true)
                    Text("Log in").tag(false)
                }
                .pickerStyle(.segmented)
                LabeledInput(label: "Username", text: $username, content: create ? nil : .username, plain: true)
                if create { LabeledInput(label: "Display name", text: $displayName, hint: "What everyone sees. You can change it later.") }
                LabeledInput(label: "Password", text: $password, hint: create ? "At least 8 characters" : nil, secure: true, content: create ? nil : .password)
                ErrorText(action.error)
                BigButton(title: create ? "Create account" : "Log in", busy: action.busy, run: submit)
            }
            .padding(20)
        }
        .scrollDismissesKeyboard(.interactively)
        .nightPage()
        .navigationTitle("Add an account")
        .navigationBarTitleDisplayMode(.inline)
    }
}

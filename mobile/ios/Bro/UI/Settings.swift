import SwiftUI

struct SettingsView: View {
    @State private var store = Store.shared

    var body: some View {
        List {
            if let me = store.me {
                Section {
                    NavigationLink { ProfileSettings(me: me) } label: { PersonRow(user: me, note: "Edit your profile", presence: false) { EmptyView() } }
                }
                Section {
                    NavigationLink { AccountSettings(me: me) } label: { Label("Account", systemImage: "person.crop.circle") }
                    NavigationLink { VoiceSettings() } label: { Label("Voice and video", systemImage: "mic") }
                    NavigationLink { LookSettings() } label: { Label("Look and sound", systemImage: "paintbrush") }
                    NavigationLink { BotSettings() } label: { Label("Bots", systemImage: "cpu") }
                }
                if me.isAppOwner {
                    Section("For the app owner") {
                        NavigationLink { PeopleSettings() } label: { Label("People", systemImage: "person.2") }
                        NavigationLink { StorageSettings() } label: { Label("Storage", systemImage: "externaldrive") }
                    }
                }
                Section {
                    Button("Switch account") { store.sheet = .accounts }
                    ConfirmButton(
                        title: "Log out?", message: "You'll need your password to come back.", action: "Log out",
                        run: { await store.logout() }, label: { Text("Log out") }
                    )
                } footer: {
                    Text("Bro app \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")")
                }
            }
        }
        .titled("Settings")
    }
}

private struct ProfileSettings: View {
    var me: User
    @State private var displayName: String
    @State private var pronouns: String
    @State private var statusText: String
    @State private var bio: String
    @State private var action = Action()

    init(me: User) {
        self.me = me
        _displayName = State(initialValue: me.displayName)
        _pronouns = State(initialValue: me.pronouns ?? "")
        _statusText = State(initialValue: me.statusText)
        _bio = State(initialValue: me.bio)
    }

    var body: some View {
        Form {
            Section {
                if let banner = Store.shared.media(Store.shared.me?.bannerUrl) { BannerImage(url: banner).listRowInsets(EdgeInsets()) }
                ImageField(path: "me", field: "bannerFileId", hasImage: Store.shared.me?.bannerUrl != nil, what: "banner") { EmptyView() }
            }
            ImageField(path: "me", field: "avatarFileId", hasImage: Store.shared.me?.avatarUrl != nil) { Avatar(user: Store.shared.me, size: 72) }
            Section("Display name") { TextField("Display name", text: $displayName) }
            Section("Pronouns") { TextField("they/them", text: $pronouns) }
            Section("Status") { TextField("What you're up to", text: $statusText) }
            Section("About me") { TextField("About me", text: $bio, axis: .vertical).lineLimit(3...8) }
            SubmitButton("Save profile", action, disabled: displayName.isEmpty) {
                action.run {
                    try await Api.raw("PATCH", "me", ["displayName": displayName, "pronouns": pronouns, "statusText": statusText, "bio": bio])
                    Store.shared.say("Profile saved")
                }
            }
        }
        .nightPage()
        .navigationTitle("Profile")
    }
}

private struct AccountSettings: View {
    var me: User
    @State private var store = Store.shared
    @State private var email = ""
    @State private var emailPassword = ""
    @State private var sentTo = ""
    @State private var current = ""
    @State private var next = ""
    @State private var mail = Action()
    @State private var change = Action()
    private struct Sent: Decodable { var sent: Bool? }

    var body: some View {
        Form {
            Section { LabeledContent("Username", value: "@\(me.username)") }
            if store.emailEnabled || store.email != nil {
                Section {
                    TextField(store.email == nil ? "Email" : "New email", text: $email)
                        .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("Your password", text: $emailPassword)
                    SubmitButton(store.email == nil ? "Add email" : "Change email", mail, disabled: emailPassword.isEmpty) {
                        mail.run {
                            let got: Sent = try await Api.call("POST", "me/email", ["email": email, "password": emailPassword])
                            sentTo = got.sent == true ? email : ""
                            if got.sent != true { store.email = nil }
                            email = ""
                            emailPassword = ""
                        }
                    }
                    if !sentTo.isEmpty { Text("Check \(sentTo) for a link to confirm it.") }
                } header: {
                    Text("Email")
                } footer: {
                    Text(store.email.map { "\($0) is confirmed. You can reset your password with it. Leave the new email empty to remove it." }
                        ?? "Add an email so you can reset your password if you forget it. Only you can see it.")
                }
            }
            Section("Password") {
                SecureField("Current password", text: $current).textContentType(.password)
                SecureField("New password, at least 8 characters", text: $next).textContentType(.newPassword)
                SubmitButton("Change password", change, disabled: current.isEmpty || next.count < 8) {
                    change.run {
                        try await Api.raw("POST", "me/password", ["current": current, "next": next])
                        current = ""
                        next = ""
                        store.say("Password changed. Your other devices were logged out.")
                    }
                }
            }
        }
        .nightPage()
        .navigationTitle("Account")
    }
}

private struct VoiceSettings: View {
    @State private var store = Store.shared
    var body: some View {
        Form {
            Section {
                Toggle("Reduce background noise", isOn: $store.prefs.noiseSuppression)
                Toggle("Cancel echo", isOn: $store.prefs.echoCancellation)
            } footer: {
                Text("Changes apply from your next call. To choose between the speaker and headphones, use the sound button in a call.")
            }
        }
        .nightPage()
        .navigationTitle("Voice and video")
    }
}

private struct LookSettings: View {
    @State private var store = Store.shared
    @State private var asked = ""

    /** The licenses ask for this to be shown wherever the sounds are used. */
    private struct Credit: Identifiable {
        var use: String, title: String, by: String, id: Int
        var cc0 = false
    }
    private let credits = [
        Credit(use: "Messages", title: "UI Notify New Message V02", by: "zenosounds", id: 885455),
        Credit(use: "Joining a call", title: "UI Notify Quest Update V03", by: "zenosounds", id: 885459),
        Credit(use: "Leaving a call", title: "UI Notify Quest Update V02", by: "zenosounds", id: 885458),
        Credit(use: "Muting, camera off and (higher) sharing ends", title: "UI Notify New Friend V01", by: "zenosounds", id: 885450),
        Credit(use: "Unmuting, camera on and (higher) sharing starts", title: "UI Notify New Friend V02", by: "zenosounds", id: 885451),
        Credit(use: "Ringing", title: "ringtone2.wav", by: "lunarrrs", id: 650311, cc0: true),
    ]

    var body: some View {
        Form {
            Picker("Theme", selection: $store.prefs.theme) {
                Text("Match my device").tag("system")
                Text("Dark").tag("dark")
                Text("Night").tag("night")
                Text("Light").tag("light")
            }
            Section {
                Toggle("Play sounds", isOn: $store.prefs.sounds)
                Toggle("Play them in silent mode", isOn: $store.prefs.soundsWhenSilent).disabled(!store.prefs.sounds)
                Button("Test sound", systemImage: "speaker.wave.2") { Sounds.shared.play(.message, always: true) }
            } header: {
                Text("Sounds")
            } footer: {
                Text("For messages, calls and muting.")
            }
            Section {
                Toggle("Show notifications", isOn: $store.prefs.notifications)
                Button("Allow notifications on this phone") {
                    Task { asked = await Alerts.ask() ? "This phone can now notify you." : "Notifications are blocked. Allow them in Settings, under Bro app." }
                }
                if !asked.isEmpty { Text(asked) }
            } header: {
                Text("Notifications")
            } footer: {
                Text("These work while Bro app is running, such as during a call. iPhones don't let sideloaded apps get them once they're closed.")
            }
            Section {
                Toggle("Keep running for calls", isOn: $store.keepRunning)
            } footer: {
                Text("Calls can ring, and messages can notify you, while you use other apps or your screen is locked. This uses more battery. It stops if you swipe Bro app away or restart, until you open the app again.")
            }
            Section {
                ForEach(credits) { c in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(c.use).font(.bro(.footnote)).foregroundStyle(Color.soft)
                        Link(c.title, destination: URL(string: "https://freesound.org/people/\(c.by)/sounds/\(c.id)/")!)
                        HStack(spacing: 4) {
                            Text("by \(c.by),")
                            Link(c.cc0 ? "CC0" : "CC BY 4.0", destination: URL(string: c.cc0 ? "https://creativecommons.org/publicdomain/zero/1.0/" : "https://creativecommons.org/licenses/by/4.0/")!)
                        }
                        .font(.bro(.footnote))
                    }
                    .buttonStyle(.borderless)
                }
            } header: {
                Text("Sound credits")
            } footer: {
                Text("From Freesound. Converted to MP3, with the volume adjusted.")
            }
            Section("Emoji credits") {
                Link("Twemoji", destination: URL(string: "https://github.com/jdecked/twemoji")!)
                Link("By Twitter and its contributors, CC BY 4.0. Made into a font.", destination: URL(string: "https://creativecommons.org/licenses/by/4.0/")!)
                    .font(.bro(.footnote))
            }
        }
        .nightPage()
        .navigationTitle("Look and sound")
    }
}

private struct BotSettings: View {
    @State private var store = Store.shared
    @State private var username = ""
    @State private var displayName = ""
    @State private var token: (name: String, value: String)?
    @State private var action = Action()
    private struct Made: Decodable { var bot: User; var token: String }
    private struct Fresh: Decodable { var token: String }

    var body: some View {
        let bots = store.users.values.filter { $0.botOwnerId == store.me?.id && !$0.disabled }.sorted { $0.username < $1.username }
        Form {
            Section {
                if let docs = URL(string: "\(Session.server)/docs/#bots") { Link("Read the API docs", destination: docs) }
            } footer: {
                Text("A bot is an account your own program controls. It can read and send messages, react, and offer slash commands.")
            }
            if let token {
                Section {
                    Text(token.value).font(.footnote.monospaced()).textSelection(.enabled)
                    Button("Copy token", systemImage: "doc.on.doc") { copy(token.value, "Token copied") }
                } header: {
                    Text("Token for \(token.name)")
                } footer: {
                    Text("Copy it now, because it won't be shown again. Anyone who has it controls the bot.")
                }
            }
            Section("New bot") {
                TextField("Username", text: $username).textInputAutocapitalization(.never).autocorrectionDisabled()
                TextField("Display name", text: $displayName)
                SubmitButton("Create bot", action, disabled: username.isEmpty) {
                    action.run {
                        let made: Made = try await Api.call("POST", "bots", ["username": username, "displayName": displayName])
                        token = (made.bot.displayName, made.token)
                        username = ""
                        displayName = ""
                    }
                }
            }
            ForEach(bots) { bot in
                Section(bot.displayName) {
                    ImageField(path: "bots/\(bot.id)", field: "avatarFileId", hasImage: bot.avatarUrl != nil) { Avatar(user: bot, size: 48, presence: true) }
                    LabeledContent("Username", value: "@\(bot.username)")
                    ForEach(store.servers.filter { s in store.canManage(s.id) && !s.members.contains { $0.userId == bot.id } }) { s in
                        Button("Add to \(s.name)") {
                            attempt {
                                try await Api.raw("POST", "servers/\(s.id)/bots", ["botId": bot.id])
                                store.say("\(bot.displayName) was added")
                            }
                        }
                    }
                    Button("New token") {
                        action.run {
                            let fresh: Fresh = try await Api.call("POST", "bots/\(bot.id)/token", [:])
                            token = (bot.displayName, fresh.token)
                        }
                    }
                    ConfirmButton(
                        title: "Delete \(bot.displayName)?", message: "Its token stops working and it leaves every server. Its messages stay.", action: "Delete bot",
                        run: { try await Api.raw("DELETE", "bots/\(bot.id)") }, label: { Text("Delete bot") }
                    )
                }
            }
        }
        .nightPage()
        .navigationTitle("Bots")
    }
}

private struct PeopleSettings: View {
    @State private var store = Store.shared
    @State private var link: (name: String, url: String)?
    private struct Fresh: Decodable { var token: String }

    var body: some View {
        let people = store.users.values.filter { !$0.isBot }.sorted { $0.displayName.localizedCompare($1.displayName) == .orderedAscending }
        List {
            if let link {
                Section {
                    Text(link.url).font(.footnote.monospaced()).textSelection(.enabled)
                    Button("Copy reset link", systemImage: "doc.on.doc") { copy(link.url, "Reset link copied") }
                } header: {
                    Text("Reset link for \(link.name)")
                } footer: {
                    Text("Send it to them privately. It works once, for a day.")
                }
            }
            Section {
                ForEach(people) { user in
                    PersonRow(user: user, note: "@\(user.username)\(user.disabled ? ", turned off" : "")") {
                        if user.id != store.me?.id { options(user) }
                    }
                }
            } footer: {
                Text("Everyone with an account. You're the only one who can see this page.")
            }
        }
        .nightPage()
        .navigationTitle("People")
    }

    private func options(_ user: User) -> some View {
        HStack(spacing: 14) {
            if user.disabled {
                Button("Turn on") { attempt { try await Api.raw("PATCH", "admin/users/\(user.id)", ["disabled": false]) } }
            } else {
                Button("Reset") {
                    attempt {
                        let fresh: Fresh = try await Api.call("POST", "admin/users/\(user.id)/reset", [:])
                        link = (user.displayName, "\(Session.server)/app/#/reset/\(fresh.token)")
                    }
                }
                .accessibilityLabel("Reset \(user.displayName)'s password")
                ConfirmButton(
                    title: "Turn off \(user.displayName)'s account?", message: "They'll be logged out everywhere, and their bots will stop. You can turn it back on.",
                    action: "Turn off account", run: { try await Api.raw("PATCH", "admin/users/\(user.id)", ["disabled": true]) }, label: { Text("Turn off") }
                )
            }
        }
        .font(.bro(.subheadline))
        .buttonStyle(.borderless)
    }
}

private struct StorageSettings: View {
    @State private var info: StorageInfo?
    @State private var action = Action()

    var body: some View {
        Form {
            if let info {
                Section {
                    ProgressView(value: min(1, info.usedBytes / max(1, info.limitBytes)))
                    Text("\(formatBytes(info.usedBytes)) of \(formatBytes(info.limitBytes)) used by \(info.fileCount) files.")
                } header: {
                    Text("IDrive e2")
                } footer: {
                    VStack(alignment: .leading, spacing: 6) {
                        if let host = info.imageHost {
                            Text("Another \(info.imageHostCount) images are on \(host) and don't count towards this.")
                        }
                        if let host = info.imageHost, let problem = info.imageHostProblem {
                            Text("\(host) is refusing new images, so they're saved here instead. It said: \(problem)").foregroundStyle(Color.danger)
                        }
                    }
                }
                Section {
                    Picker("Delete old files", selection: bind(\.cleanupDays, 0)) {
                        Text("Never").tag(0)
                        Text("After 30 days").tag(30)
                        Text("After 90 days").tag(90)
                        Text("After 6 months").tag(180)
                        Text("After a year").tag(365)
                    }
                    Picker("Only files bigger than", selection: bind(\.cleanupMinMb, 0)) {
                        Text("Any size").tag(0)
                        Text("5 MB").tag(5)
                        Text("10 MB").tag(10)
                        Text("25 MB").tag(25)
                    }
                    .disabled(info.cleanupDays == 0)
                } header: {
                    Text("Automatic clean-up")
                } footer: {
                    Text("Runs once a day. Messages stay, but their deleted files can't be recovered.")
                }
            } else if action.error == nil {
                ProgressView()
            }
            ErrorText(action.error)
        }
        .nightPage()
        .navigationTitle("Storage")
        .onAppear { action.run { info = try await Api.get("admin/storage") } }
    }

    private func bind(_ key: WritableKeyPath<StorageInfo, Int>, _ fallback: Int) -> Binding<Int> {
        Binding(
            get: { info?[keyPath: key] ?? fallback },
            set: { value in
                info?[keyPath: key] = value
                guard let info else { return }
                attempt { try await Api.raw("PATCH", "admin/storage", ["cleanupDays": info.cleanupDays, "cleanupMinMb": info.cleanupMinMb]) }
            }
        )
    }
}

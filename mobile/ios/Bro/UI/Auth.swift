import SwiftUI

/** Accepts a whole invite link or just the code. */
func inviteCode(_ text: String) -> String {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if let found = text.range(of: #"#/invite/[\w-]+"#, options: .regularExpression) {
        return String(text[found].dropFirst("#/invite/".count))
    }
    return text
}

private struct ServerStatus: Decodable {
    var needsSetup: Bool
    var setupReady: Bool
    var emailEnabled: Bool
}

private struct TokenReply: Decodable { var token: String }

struct AuthView: View {
    enum Mode { case login, register, forgot }
    @State private var hasServer = !Session.server.isEmpty
    @State private var status: ServerStatus?
    @State private var mode = Mode.login
    @State private var action = Action()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Image("Logo").resizable().frame(width: 64, height: 64)
                content
            }
            .frame(maxWidth: 420, alignment: .leading)
            .padding(24)
            .padding(.top, 32)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Color.page)
        .task(id: hasServer) { if hasServer && status == nil { check() } }
    }

    private func check() {
        action.run { status = try await Api.get("auth/status") }
    }

    @ViewBuilder private var content: some View {
        if !hasServer {
            ServerAddress { hasServer = true; status = nil; check() }
        } else if let status {
            if status.needsSetup {
                if status.setupReady {
                    SetupForm()
                } else {
                    Heading("Almost there", "Add OWNER_SETUP_CODE to your GitHub secrets, run the Deploy workflow again, then try again.")
                    BigButton(title: "Try again", busy: action.busy) { check() }
                }
            } else {
                switch mode {
                case .login: LoginForm(mode: $mode)
                case .register: RegisterForm(mode: $mode)
                case .forgot: ForgotForm(mode: $mode, emailEnabled: status.emailEnabled)
                }
            }
        } else if let error = action.error {
            Heading("Bro app", error)
            BigButton(title: "Try again") { check() }
            Button("Change server address") { hasServer = false }
        } else {
            Heading("Bro app", "Connecting")
            ProgressView()
        }
    }
}

private struct Heading: View {
    var title: String
    var text: String?
    init(_ title: String, _ text: String? = nil) {
        self.title = title
        self.text = text
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.bro(.title1, .bold))
            if let text { Text(text).foregroundStyle(Color.soft) }
        }
    }
}

struct LabeledInput: View {
    var label: String
    @Binding var text: String
    var hint: String?
    var secure = false
    var content: UITextContentType?
    var keyboard = UIKeyboardType.default
    var plain = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.bro(.subheadline, .semibold))
            Group {
                if secure { SecureField("", text: $text) } else { TextField("", text: $text) }
            }
            .textContentType(content)
            .keyboardType(keyboard)
            .textInputAutocapitalization(plain || secure ? .never : .sentences)
            .autocorrectionDisabled(plain || secure)
            .padding(.horizontal, 12)
            .frame(height: 46)
            .background(Color.field, in: RoundedRectangle(cornerRadius: 10))
            .accessibilityLabel(label)
            if let hint { Text(hint).font(.bro(.footnote)).foregroundStyle(Color.soft) }
        }
    }
}

func enter(_ path: String, _ body: [String: Any]) async throws {
    let reply: TokenReply = try await Api.call("POST", path, body)
    await Store.shared.login(reply.token)
}

private struct LoginForm: View {
    @Binding var mode: AuthView.Mode
    @State private var username = ""
    @State private var password = ""
    @State private var action = Action()

    private func submit() {
        action.run { try await enter("auth/login", ["username": username, "password": password]) }
    }

    var body: some View {
        Heading("Log in to Bro app")
        LabeledInput(label: "Username", text: $username, content: .username, plain: true)
        LabeledInput(label: "Password", text: $password, secure: true, content: .password)
            .onSubmit(submit)
        ErrorText(action.error)
        BigButton(title: "Log in", busy: action.busy, run: submit)
        HStack {
            Button("Forgot password?") { mode = .forgot }
            Spacer()
            Button("I have an invite") { mode = .register }
        }
    }
}

private struct RegisterForm: View {
    @Binding var mode: AuthView.Mode
    @State private var invite = ""
    @State private var username = ""
    @State private var displayName = ""
    @State private var password = ""
    @State private var action = Action()

    var body: some View {
        Heading("Join Bro app", "You need an invite to join. Ask whoever runs your server for one.")
        LabeledInput(label: "Invite link or code", text: $invite, plain: true)
        LabeledInput(label: "Username", text: $username, content: .username, plain: true)
        LabeledInput(label: "Display name", text: $displayName, hint: "What everyone sees. You can change it later.", content: .nickname)
        LabeledInput(label: "Password", text: $password, hint: "At least 8 characters", secure: true, content: .newPassword)
        ErrorText(action.error)
        BigButton(title: "Create account", busy: action.busy) {
            action.run {
                try await enter("auth/register", ["invite": inviteCode(invite), "username": username, "displayName": displayName, "password": password])
            }
        }
        Button("I already have an account") { mode = .login }
    }
}

private struct SetupForm: View {
    @State private var code = ""
    @State private var username = ""
    @State private var displayName = ""
    @State private var password = ""
    @State private var action = Action()

    var body: some View {
        Heading("Set up Bro app", "This creates the owner account. Everyone else joins with an invite from you.")
        LabeledInput(label: "Setup code", text: $code, hint: "The OWNER_SETUP_CODE you saved in GitHub", secure: true)
        LabeledInput(label: "Username", text: $username, content: .username, plain: true)
        LabeledInput(label: "Display name", text: $displayName, content: .nickname)
        LabeledInput(label: "Password", text: $password, hint: "At least 8 characters", secure: true, content: .newPassword)
        ErrorText(action.error)
        BigButton(title: "Create owner account", busy: action.busy) {
            action.run {
                try await enter("auth/setup", ["code": code, "username": username, "displayName": displayName, "password": password])
            }
        }
    }
}

private struct ForgotForm: View {
    @Binding var mode: AuthView.Mode
    var emailEnabled: Bool
    @State private var account = ""
    @State private var sent = false
    @State private var action = Action()

    private var intro: String {
        if !emailEnabled { return "Ask the app owner for a reset link. They can make one in Settings, under People." }
        if sent { return "If that account has a confirmed email, a reset link is on its way. No email on your account? Ask the app owner for a link." }
        return "We'll email a reset link to the address on your account."
    }

    var body: some View {
        Heading(sent ? "Check your email" : "Reset your password", intro)
        if emailEnabled && !sent {
            LabeledInput(label: "Username or email", text: $account, content: .username, plain: true)
            ErrorText(action.error)
            BigButton(title: "Send reset link", busy: action.busy) {
                action.run {
                    try await Api.raw("POST", "auth/forgot", ["account": account])
                    sent = true
                }
            }
        }
        Button("Back to log in") { mode = .login }
    }
}

private struct ServerAddress: View {
    var done: () -> Void
    @State private var address = Session.server
    @State private var action = Action()

    var body: some View {
        Heading("Connect to your server", "Enter the address of your Bro app website.")
        LabeledInput(label: "Address", text: $address, hint: "Such as bro-app.yourname.workers.dev", keyboard: .URL, plain: true)
        ErrorText(action.error)
        BigButton(title: "Connect", busy: action.busy) {
            action.run {
                try Session.setServer(address)
                done()
            }
        }
    }
}

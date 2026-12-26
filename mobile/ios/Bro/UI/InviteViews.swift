import SwiftUI

/** The codes of any invites to this Bro app in a message, once each. */
func invites(in text: String) -> [String] {
    guard text.contains("#/invite/"), let base = URLComponents(string: Session.server), var host = base.host else { return [] }
    if let port = base.port { host += ":\(port)" }
    var visible = text
    // Links inside code and spoilers are left alone.
    for hidden in [#"```[\s\S]*?```"#, #"`[^`\n]+`"#, #"\|\|[\s\S]+?\|\|"#] {
        visible = visible.replacingOccurrences(of: hidden, with: " ", options: .regularExpression)
    }
    let pattern = "https?://" + NSRegularExpression.escapedPattern(for: host) + #"/app/?#/invite/[\w-]+"#
    var codes: [String] = []
    var from = visible.startIndex
    while codes.count < 3, let found = visible.range(of: pattern, options: [.regularExpression, .caseInsensitive], range: from..<visible.endIndex) {
        let code = inviteCode(String(visible[found]))
        if !codes.contains(code) { codes.append(code) }
        from = found.upperBound
    }
    return codes
}

/** Joins and opens the server. */
@MainActor
func joinInvite(_ code: String) async throws {
    struct Joined: Decodable { var serverId: String }
    let joined: Joined = try await Api.call("POST", "invites/\(escaped(code))/join", [:])
    await showServer(joined.serverId)
}

@MainActor
func showServer(_ id: String) async {
    let store = Store.shared
    await waitFor { store.server(id) != nil }
    store.path = []
    store.selectServer(id)
    store.sheet = nil
}

/** Looks an invite up, and keeps the answer for a minute so scrolling doesn't ask again. */
@MainActor
@Observable
private final class InviteLookup {
    private static var known: [String: (at: Date, info: InviteInfo)] = [:]
    var info: InviteInfo?
    var error: String?

    /** A server you're in is always up to date, so prefer that. */
    var server: Server? { info.flatMap { Store.shared.server($0.serverId) } }
    var name: String { server?.name ?? info?.serverName ?? "" }
    var icon: String? { server == nil ? info?.iconUrl : server?.iconUrl }
    var members: String {
        let count = server?.members.count ?? info?.memberCount ?? 0
        return count == 1 ? "1 member" : "\(count) members"
    }

    func load(_ code: String) async {
        if let found = Self.known[code], found.at.timeIntervalSinceNow > -60 {
            info = found.info
            return
        }
        do {
            let found: InviteInfo = try await Api.get("invites/\(escaped(code))")
            Self.known[code] = (Date(), found)
            info = found
        } catch is CancellationError {
        } catch {
            self.error = errorText(error)
        }
    }
}

private struct InviteIcon: View {
    var lookup: InviteLookup
    var size: CGFloat
    var body: some View {
        if let info = lookup.info {
            Picture(id: info.serverId, name: lookup.name, url: lookup.icon, size: size)
        } else {
            RoundedRectangle(cornerRadius: size * 0.36, style: .continuous).fill(Color.soft.opacity(0.18)).frame(width: size, height: size)
        }
    }
}

/** Shown under a message with an invite link in it. */
struct InviteCard: View {
    var code: String
    @State private var lookup = InviteLookup()
    @State private var action = Action()

    var body: some View {
        HStack(spacing: 12) {
            InviteIcon(lookup: lookup, size: 44)
            VStack(alignment: .leading, spacing: 2) {
                Text(lookup.info != nil ? lookup.name : lookup.error != nil ? "Invite not available" : "Loading invite").fontWeight(.semibold).lineLimit(1)
                Text(action.error ?? lookup.error ?? (lookup.info == nil ? "Server invite" : "Server invite, \(lookup.members)"))
                    .font(.footnote).foregroundStyle(action.error == nil ? Color.soft : Color.dangerText).lineLimit(2)
            }
            Spacer(minLength: 4)
            if let info = lookup.info {
                let joined = lookup.server != nil
                Button {
                    action.run { if joined { await showServer(info.serverId) } else { try await joinInvite(code) } }
                } label: {
                    Group {
                        if action.busy { ProgressView() } else { Text(joined ? "Open" : "Join").fontWeight(.semibold) }
                    }
                    .frame(minWidth: 40)
                    .frame(height: 40)
                    .padding(.horizontal, 12)
                    .foregroundStyle(joined ? Color.ink : Color.goInk)
                    .background(joined ? Color.soft.opacity(0.18) : Color.go, in: RoundedRectangle(cornerRadius: 10))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(joined ? "Open" : "Join") \(lookup.name)")
            }
        }
        .padding(12)
        .frame(maxWidth: 360, minHeight: 68)
        .background(Color.field, in: RoundedRectangle(cornerRadius: 14))
        .task { await lookup.load(code) }
    }
}

/** Asks before joining, for when an invite link is pressed. */
struct JoinServer: View {
    var code: String
    @State private var lookup = InviteLookup()
    @State private var action = Action()

    var body: some View {
        VStack(spacing: 14) {
            if let info = lookup.info {
                let joined = lookup.server != nil
                InviteIcon(lookup: lookup, size: 76)
                VStack(spacing: 4) {
                    Text(lookup.name).font(.title2.bold()).multilineTextAlignment(.center)
                    Text(joined ? "You're already in this server" : info.inviter.map { "Invited by \($0), \(lookup.members)" } ?? lookup.members)
                        .foregroundStyle(Color.soft).multilineTextAlignment(.center)
                }
                ErrorText(action.error)
                BigButton(title: joined ? "Open server" : "Join server", busy: action.busy) {
                    action.run { if joined { await showServer(info.serverId) } else { try await joinInvite(code) } }
                }
            } else if let error = lookup.error {
                ErrorText(error)
            } else {
                ProgressView()
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .titled("Server invite")
        .presentationDetents([.height(340), .large])
        .task { await lookup.load(code) }
    }
}

import Foundation

/** The same small, chat-flavoured markdown the website uses. */
enum Markdown {
    indirect enum Inline: Hashable {
        case text(String)
        case code(String)
        case link([Inline], String)
        /** An emoji from Discord, by its name and number. */
        case outside(String, String)
        case spoiler([Inline])
        case bold([Inline])
        case underline([Inline])
        case strike([Inline])
        case italic([Inline])
        case mention(String)
        case emoji(String)
    }

    enum Block: Hashable {
        case code(String)
        case heading(Int, [Inline])
        case quote([Inline])
        case list(ordered: Bool, start: Int, items: [[Inline]])
        case text([Inline])
        case small([Inline])
        case jumbo(String)
    }

    private enum Rule: CaseIterable {
        case escape, code, outside, namedLink, link, spoiler, bold, underline, strike, star, under, mention, emoji
    }

    private static func regex(_ pattern: String, _ options: NSRegularExpression.Options = []) -> NSRegularExpression {
        // These are all fixed, so a mistake would show up on the first launch.
        try! NSRegularExpression(pattern: pattern, options: options)
    }

    // Earlier rules win when two match at the same place.
    private static let rules: [(Rule, NSRegularExpression)] = [
        (.escape, regex(#"\\([!-/:-@\[-`{-~])"#)),
        (.code, regex(#"`([^`\n]+)`"#)),
        (.outside, regex(#"<a?:(\w{2,32}):(\d{15,22})>"#)),
        (.namedLink, regex(#"\[([^\]\n]+)\]\((https?://[^\s<>()]+)\)"#)),
        (.link, regex(#"https?://[^\s<>]+"#)),
        (.spoiler, regex(#"\|\|([\s\S]+?)\|\|"#)),
        (.bold, regex(#"\*\*([\s\S]+?)\*\*(?!\*)"#)),
        (.underline, regex(#"__([\s\S]+?)__(?!_)"#)),
        (.strike, regex(#"~~([\s\S]+?)~~"#)),
        (.star, regex(#"\*(?=\S)([^*\n]*?[^*\s])\*"#)),
        (.under, regex(#"(?<!\w)_(?=\S)([^_\n]*?[^_\s])_(?!\w)"#)),
        (.emoji, regex(#":([a-z0-9_]{2,32}):"#, [.caseInsensitive])),
        (.mention, regex(#"(?<![\w@])@([a-z0-9_]{2,24})\b"#, [.caseInsensitive])),
    ]

    private static let address = regex(#"https?://[^\s<>()\]]+"#)

    /** The addresses in a message. */
    static func links(_ text: String) -> [String] {
        var out: [String] = []
        for match in address.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let range = Range(match.range, in: text) else { continue }
            let link = trimUrl(String(text[range]))
            if !out.contains(link) { out.append(link) }
        }
        return out
    }

    private static func trimUrl(_ url: String) -> String {
        // Leave trailing punctuation outside the link, but keep balanced brackets.
        let marks = CharacterSet(charactersIn: ".,!?;:'\"")
        func trim(_ s: String) -> String {
            var s = s
            while let last = s.unicodeScalars.last, marks.contains(last) { s.removeLast() }
            return s
        }
        var out = trim(url)
        while out.hasSuffix(")"), out.filter({ $0 == "(" }).count < out.filter({ $0 == ")" }).count {
            out = trim(String(out.dropLast()))
        }
        return out
    }

    /** Inside a link, there can't be another one. */
    static func inline(_ source: String, linked: Bool = false) -> [Inline] {
        let text = source as NSString
        var out: [Inline] = []
        var at = 0
        func plain(_ s: String) {
            if s.isEmpty { return }
            if case .text(let before)? = out.last { out[out.count - 1] = .text(before + s) } else { out.append(.text(s)) }
        }
        while at < text.length {
            let rest = NSRange(location: at, length: text.length - at)
            var best: (Rule, NSTextCheckingResult)?
            for (rule, regex) in rules {
                if linked && (rule == .namedLink || rule == .link || rule == .mention) { continue }
                // Look-behinds need to see the text before the range.
                guard let m = regex.firstMatch(in: source, options: [.withTransparentBounds], range: rest) else { continue }
                if best == nil || m.range.location < best!.1.range.location { best = (rule, m) }
            }
            guard let (rule, m) = best else { break }
            plain(text.substring(with: NSRange(location: at, length: m.range.location - at)))
            at = m.range.location + m.range.length
            func group(_ i: Int) -> String { text.substring(with: m.range(at: i)) }
            switch rule {
            case .escape: plain(group(1))
            case .code: out.append(.code(group(1)))
            case .outside: out.append(.outside(group(1), group(2)))
            case .namedLink: out.append(.link(group(1) == group(2) ? [.text(group(1))] : inline(group(1), linked: true), group(2)))
            case .link:
                let whole = group(0)
                let url = trimUrl(whole)
                out.append(.link([.text(url)], url))
                plain(String(whole.dropFirst(url.count)))
            case .spoiler: out.append(.spoiler(inline(group(1))))
            case .bold: out.append(.bold(inline(group(1))))
            case .underline: out.append(.underline(inline(group(1))))
            case .strike: out.append(.strike(inline(group(1))))
            case .star, .under: out.append(.italic(inline(group(1))))
            case .mention: out.append(.mention(group(1)))
            case .emoji: out.append(.emoji(group(1)))
            }
        }
        plain(text.substring(from: at))
        return out
    }

    private static let fence = regex(#"```(?:([\w+#-]*)\n)?([\s\S]*?)```"#)
    private static let bullet = regex(#"^\s{0,3}[-*] (.+)"#)
    private static let numbered = regex(#"^\s{0,3}(\d{1,9})\. (.+)"#)

    private static func groups(_ regex: NSRegularExpression, _ line: String) -> [String]? {
        guard let m = regex.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) else { return nil }
        return (0..<m.numberOfRanges).map { i in
            Range(m.range(at: i), in: line).map { String(line[$0]) } ?? ""
        }
    }

    private static func paragraphs(_ text: String, into blocks: inout [Block]) {
        var para: [String] = []
        func flush() {
            let joined = para.joined(separator: "\n").trimmingCharacters(in: .newlines)
            if !joined.isEmpty { blocks.append(.text(inline(joined))) }
            para = []
        }
        let lines = text.components(separatedBy: "\n")
        var i = 0
        while i < lines.count {
            let line = lines[i]
            let hashes = line.prefix { $0 == "#" }.count
            if (1...3).contains(hashes), line.dropFirst(hashes).hasPrefix(" "), line.count > hashes + 1 {
                flush()
                blocks.append(.heading(hashes, inline(String(line.dropFirst(hashes + 1)))))
                i += 1
            } else if line.hasPrefix("-# "), line.count > 3 {
                flush()
                var small: [String] = []
                while i < lines.count, lines[i].hasPrefix("-# "), lines[i].count > 3 {
                    small.append(String(lines[i].dropFirst(3)))
                    i += 1
                }
                blocks.append(.small(inline(small.joined(separator: "\n"))))
            } else if line == ">" || line.hasPrefix("> ") {
                flush()
                var quote: [String] = []
                while i < lines.count, lines[i] == ">" || lines[i].hasPrefix("> ") {
                    quote.append(String(lines[i].dropFirst(2)))
                    i += 1
                }
                blocks.append(.quote(inline(quote.joined(separator: "\n"))))
            } else if groups(bullet, line) != nil {
                flush()
                var items: [[Inline]] = []
                while i < lines.count, let m = groups(bullet, lines[i]) {
                    items.append(inline(m[1]))
                    i += 1
                }
                blocks.append(.list(ordered: false, start: 1, items: items))
            } else if let first = groups(numbered, line) {
                flush()
                var items: [[Inline]] = []
                while i < lines.count, let m = groups(numbered, lines[i]) {
                    items.append(inline(m[2]))
                    i += 1
                }
                blocks.append(.list(ordered: true, start: Int(first[1]) ?? 1, items: items))
            } else {
                para.append(line)
                i += 1
            }
        }
        flush()
    }

    private static var cache: [String: [Block]] = [:]

    @MainActor
    static func blocks(_ source: String) -> [Block] {
        if let known = cache[source] { return known }
        var blocks: [Block] = []
        if source.count <= 30 && isOnlyEmoji(source) {
            blocks = [.jumbo(source)]
        } else {
            let text = source as NSString
            var at = 0
            for m in fence.matches(in: source, range: NSRange(location: 0, length: text.length)) {
                var code = text.substring(with: m.range(at: 2))
                if code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { continue }
                if code.hasSuffix("\n") { code.removeLast() }
                paragraphs(text.substring(with: NSRange(location: at, length: m.range.location - at)), into: &blocks)
                blocks.append(.code(code))
                at = m.range.location + m.range.length
            }
            paragraphs(text.substring(from: at), into: &blocks)
        }
        if cache.count > 800 { cache = [:] }
        cache[source] = blocks
        return blocks
    }

    private static func isOnlyEmoji(_ text: String) -> Bool {
        var found = false
        for c in text {
            if c.isWhitespace { continue }
            guard let first = c.unicodeScalars.first, first.properties.isEmoji, first.properties.isEmojiPresentation || c.unicodeScalars.count > 1 else { return false }
            // Digits count as emoji too, unless they're a keycap.
            if first.isASCII { return false }
            found = true
        }
        return found
    }

    private static let previews: [(NSRegularExpression, String)] = [
        (regex(#"```[\w+#-]*\n?|```"#), ""),
        (regex(#"\|\|[\s\S]+?\|\|"#), "[spoiler]"),
        (regex(#"<a?:\w{2,32}:\d{15,22}>"#), ""),
        (regex(#"\[([^\]\n]+)\]\(https?:[^)]+\)"#), "$1"),
        (regex(#"(\*\*|__|~~|`)"#), ""),
        (regex(#"(^|[^\w*])[*_]([^*_\n]+)[*_](?![\w*])"#), "$1$2"),
        (regex(#"^\s*(?:-#|[-*]|#{1,3}|>)\s+"#, [.anchorsMatchLines]), ""),
        (regex(#"\s+"#), " "),
    ]

    /** One line of plain text, for previews. */
    static func plain(_ text: String) -> String {
        if let picture = onlyImage(text) { return picture }
        var out = text
        for (regex, with) in previews {
            out = regex.stringByReplacingMatches(in: out, range: NSRange(out.startIndex..., in: out), withTemplate: with)
        }
        return out.trimmingCharacters(in: .whitespaces)
    }
}

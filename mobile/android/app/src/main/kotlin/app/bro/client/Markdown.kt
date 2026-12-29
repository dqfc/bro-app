package app.bro.client

/** The same small, chat-flavoured markdown the website uses. */
object Markdown {
    sealed interface Inline {
        data class Text(val text: String) : Inline
        data class Code(val text: String) : Inline
        data class Link(val label: List<Inline>, val url: String) : Inline

        /** An emoji from Discord, by its name and number. */
        data class Outside(val name: String, val id: String) : Inline
        data class Mention(val name: String) : Inline
        data class Emoji(val name: String) : Inline
        data class Spoiler(val inner: List<Inline>) : Inline
        data class Bold(val inner: List<Inline>) : Inline
        data class Underline(val inner: List<Inline>) : Inline
        data class Strike(val inner: List<Inline>) : Inline
        data class Italic(val inner: List<Inline>) : Inline
    }

    sealed interface Block {
        data class Code(val text: String) : Block
        data class Heading(val level: Int, val text: List<Inline>) : Block
        data class Quote(val text: List<Inline>) : Block
        data class Items(val ordered: Boolean, val start: Int, val items: List<List<Inline>>) : Block
        data class Text(val text: List<Inline>) : Block
        data class Small(val text: List<Inline>) : Block
        data class Jumbo(val text: String) : Block
    }

    private enum class Rule(pattern: String, ignoreCase: Boolean = false) {
        // Earlier rules win when two match at the same place.
        Escape("""\\([!-/:-@\[-`{-~])"""),
        Code("""`([^`\n]+)`"""),
        Outside("""<a?:(\w{2,32}):(\d{15,22})>"""),
        NamedLink("""\[([^\]\n]+)\]\((https?://[^\s<>()]+)\)"""),
        Link("""https?://[^\s<>]+"""),
        Spoiler("""\|\|([\s\S]+?)\|\|"""),
        Bold("""\*\*([\s\S]+?)\*\*(?!\*)"""),
        Underline("""__([\s\S]+?)__(?!_)"""),
        Strike("""~~([\s\S]+?)~~"""),
        Star("""\*(?=\S)([^*\n]*?[^*\s])\*"""),
        Under("""(?<!\w)_(?=\S)([^_\n]*?[^_\s])_(?!\w)"""),
        Mention("""(?<![\w@])@([a-z0-9_]{2,24})\b""", true),
        Emoji(""":([a-z0-9_]{2,32}):""", true);

        val regex = if (ignoreCase) Regex(pattern, RegexOption.IGNORE_CASE) else Regex(pattern)
    }

    private fun trimUrl(url: String): String {
        // Leave trailing punctuation outside the link, but keep balanced brackets.
        fun trim(s: String) = s.trimEnd('.', ',', '!', '?', ';', ':', '\'', '"')
        var out = trim(url)
        while (out.endsWith(")") && out.count { it == '(' } < out.count { it == ')' }) out = trim(out.dropLast(1))
        return out
    }

    /** Inside a link, there can't be another one. */
    fun inline(source: String, linked: Boolean = false): List<Inline> {
        val out = mutableListOf<Inline>()
        var at = 0
        fun plain(s: String) {
            if (s.isEmpty()) return
            val before = out.lastOrNull()
            if (before is Inline.Text) out[out.lastIndex] = Inline.Text(before.text + s) else out += Inline.Text(s)
        }
        while (at < source.length) {
            var rule: Rule? = null
            var match: MatchResult? = null
            for (r in Rule.entries) {
                if (linked && (r == Rule.NamedLink || r == Rule.Link || r == Rule.Mention)) continue
                val m = r.regex.find(source, at) ?: continue
                if (match == null || m.range.first < match.range.first) {
                    rule = r
                    match = m
                }
            }
            if (rule == null || match == null) break
            plain(source.substring(at, match.range.first))
            at = match.range.last + 1
            val group = match.groupValues
            when (rule) {
                Rule.Escape -> plain(group[1])
                Rule.Code -> out += Inline.Code(group[1])
                Rule.Outside -> out += Inline.Outside(group[1], group[2])
                Rule.NamedLink -> out += Inline.Link(if (group[1] == group[2]) listOf(Inline.Text(group[1])) else inline(group[1], linked = true), group[2])
                Rule.Link -> {
                    val url = trimUrl(group[0])
                    out += Inline.Link(listOf(Inline.Text(url)), url)
                    plain(group[0].drop(url.length))
                }
                Rule.Spoiler -> out += Inline.Spoiler(inline(group[1]))
                Rule.Bold -> out += Inline.Bold(inline(group[1]))
                Rule.Underline -> out += Inline.Underline(inline(group[1]))
                Rule.Strike -> out += Inline.Strike(inline(group[1]))
                Rule.Star, Rule.Under -> out += Inline.Italic(inline(group[1]))
                Rule.Mention -> out += Inline.Mention(group[1])
                Rule.Emoji -> out += Inline.Emoji(group[1])
            }
        }
        plain(source.substring(at))
        return out
    }

    private val fence = Regex("""```(?:([\w+#-]*)\n)?([\s\S]*?)```""")
    private val heading = Regex("""^(#{1,3}) (.+)""")
    private val bullet = Regex("""^\s{0,3}[-*] (.+)""")
    private val numbered = Regex("""^\s{0,3}(\d{1,9})\. (.+)""")

    private fun isSmall(line: String) = line.startsWith("-# ") && line.length > 3
    private fun isQuote(line: String) = line == ">" || line.startsWith("> ")

    private fun paragraphs(text: String, blocks: MutableList<Block>) {
        val para = mutableListOf<String>()
        fun flush() {
            val joined = para.joinToString("\n").trim('\n')
            if (joined.isNotEmpty()) blocks += Block.Text(inline(joined))
            para.clear()
        }
        val lines = text.split("\n")
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            val title = heading.find(line)
            val first = numbered.find(line)
            if (title != null) {
                flush()
                blocks += Block.Heading(title.groupValues[1].length, inline(title.groupValues[2]))
                i++
            } else if (isSmall(line)) {
                flush()
                val small = mutableListOf<String>()
                while (i < lines.size && isSmall(lines[i])) small += lines[i++].drop(3)
                blocks += Block.Small(inline(small.joinToString("\n")))
            } else if (isQuote(line)) {
                flush()
                val quote = mutableListOf<String>()
                while (i < lines.size && isQuote(lines[i])) quote += lines[i++].drop(2)
                blocks += Block.Quote(inline(quote.joinToString("\n")))
            } else if (bullet.containsMatchIn(line)) {
                flush()
                val items = mutableListOf<List<Inline>>()
                while (i < lines.size) items += inline(bullet.find(lines[i])?.groupValues?.get(1) ?: break).also { i++ }
                blocks += Block.Items(false, 1, items)
            } else if (first != null) {
                flush()
                val items = mutableListOf<List<Inline>>()
                while (i < lines.size) items += inline(numbered.find(lines[i])?.groupValues?.get(2) ?: break).also { i++ }
                blocks += Block.Items(true, first.groupValues[1].toInt(), items)
            } else {
                para += line
                i++
            }
        }
        flush()
    }

    private val cache = object : LinkedHashMap<String, List<Block>>(200, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, List<Block>>?) = size > 800
    }

    fun blocks(source: String): List<Block> = cache[source] ?: parse(source).also { cache[source] = it }

    private fun parse(source: String): List<Block> {
        if (source.length <= 30 && isOnlyEmoji(source)) return listOf(Block.Jumbo(source))
        val blocks = mutableListOf<Block>()
        var at = 0
        for (m in fence.findAll(source)) {
            val code = m.groupValues[2]
            if (code.isBlank()) continue
            paragraphs(source.substring(at, m.range.first), blocks)
            blocks += Block.Code(code.removeSuffix("\n"))
            at = m.range.last + 1
        }
        paragraphs(source.substring(at), blocks)
        return blocks
    }

    private fun isOnlyEmoji(text: String): Boolean {
        var found = false
        for (c in text.codePoints().toArray()) {
            when {
                c in 0x1F000..0x1FAFF || c in 0x2600..0x27BF || c in 0x2B00..0x2BFF || c in 0x2300..0x23FF -> found = true
                // Joiners, colour variants and flag tags, which come between emoji.
                Character.isWhitespace(c) || c == 0x200D || c == 0xFE0F || c == 0x20E3 || c in 0xE0020..0xE007F -> {}
                else -> return false
            }
        }
        return found
    }

    private val previews = listOf(
        Regex("""```[\w+#-]*\n?|```""") to "",
        Regex("""\|\|[\s\S]+?\|\|""") to "[spoiler]",
        Regex("""<a?:\w{2,32}:\d{15,22}>""") to "",
        Regex("""\[([^\]\n]+)\]\(https?:[^)]+\)""") to "$1",
        Regex("""(\*\*|__|~~|`)""") to "",
        Regex("""(^|[^\w*])[*_]([^*_\n]+)[*_](?![\w*])""") to "$1$2",
        Regex("""^\s*(?:-#|[-*]|#{1,3}|>)\s+""", RegexOption.MULTILINE) to "",
        Regex("""\s+""") to " ",
    )

    private val address = Regex("""https?://[^\s<>()\]]+""")

    /** The addresses in a message. */
    fun links(text: String): List<String> = address.findAll(text).map { trimUrl(it.value) }.distinct().toList()

    /** One line of plain text, for previews. */
    fun plain(text: String): String = onlyImage(text) ?: previews.fold(text) { out, (regex, with) -> out.replace(regex, with) }.trim()
}

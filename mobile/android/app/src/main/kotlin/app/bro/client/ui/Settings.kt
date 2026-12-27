package app.bro.client.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import app.bro.client.Alerts
import app.bro.client.Api
import app.bro.client.BuildConfig
import app.bro.client.Message
import app.bro.client.Push
import app.bro.client.Session
import app.bro.client.Sound
import app.bro.client.Sounds
import app.bro.client.StorageInfo
import app.bro.client.Sheet
import app.bro.client.Store
import app.bro.client.Updates
import app.bro.client.User
import app.bro.client.Voice
import app.bro.client.attempt
import app.bro.client.formatBytes
import app.bro.client.obj
import kotlinx.serialization.Serializable

private enum class Tab(val label: String) {
    Profile("Profile"), Account("Account"), Voice("Voice and video"), Look("Look and sound"), Bots("Bots"), People("People"), Storage("Storage")
}

@Composable
fun SettingsScreen(close: () -> Unit) {
    var tab by remember { mutableStateOf<Tab?>(null) }
    val me = Store.me ?: return
    val now = tab
    if (now != null) {
        BackHandler { tab = null }
        Panel(now.label, { tab = null }, back = true) {
            when (now) {
                Tab.Profile -> ProfileSettings(me)
                Tab.Account -> AccountSettings(me)
                Tab.Voice -> VoiceSettings()
                Tab.Look -> LookSettings()
                Tab.Bots -> BotSettings()
                Tab.People -> PeopleSettings()
                Tab.Storage -> StorageSettings()
            }
        }
        return
    }
    @Composable
    fun Entry(t: Tab, icon: androidx.compose.ui.graphics.vector.ImageVector) = Line(icon, t.label, end = { Icon(Ico.ChevronRight, null, Modifier.size(18.dp), tint = C.soft) }) { tab = t }
    Panel("Settings", close) {
        PersonRow(me, "Edit your profile", presence = false, click = { tab = Tab.Profile }) { Icon(Ico.ChevronRight, null, Modifier.size(18.dp), tint = C.soft) }
        Column {
            Entry(Tab.Account, Ico.Person)
            Entry(Tab.Voice, Ico.Mic)
            Entry(Tab.Look, Ico.Palette)
            Entry(Tab.Bots, Ico.Bot)
        }
        if (me.isAppOwner) Section("For the app owner") {
            Column {
                Entry(Tab.People, Ico.People)
                Entry(Tab.Storage, Ico.Storage)
            }
        }
        Line(Ico.People, "Switch account") { Store.sheet = Sheet.Accounts }
        Line(Ico.Leave, "Log out", danger = true) { Store.ask("Log out?", "You'll need your password to come back.", "Log out") { Store.logout() } }
        if (Updates.available) Line(Ico.Download, "Check for updates") { Updates.checkNow() }
        Soft("Bro app ${BuildConfig.VERSION_NAME}", Modifier.padding(start = 6.dp), 13)
    }
}

@Composable
private fun ProfileSettings(me: User) {
    var displayName by remember { mutableStateOf(me.displayName) }
    var statusText by remember { mutableStateOf(me.statusText) }
    var bio by remember { mutableStateOf(me.bio) }
    var pronouns by remember { mutableStateOf(me.pronouns) }
    val action = rememberAction()
    ImageField("me", "avatarFileId", me.avatarUrl != null) { Avatar(me, 76.dp) }
    if (me.bannerUrl != null) RemoteImage(Store.media(me.bannerUrl), "Your banner", Modifier.fillMaxWidth().aspectRatio(3f).clip(RoundedCornerShape(12.dp)).background(C.field)) {}
    ImageField("me", "bannerFileId", me.bannerUrl != null, "banner", 960, 320) {}
    Field(displayName, { displayName = it }, "Display name")
    Field(pronouns, { pronouns = it }, "Pronouns", hint = "Such as they/them")
    Field(statusText, { statusText = it }, "Status", hint = "What you're up to. It shows beside your picture.")
    Field(bio, { bio = it }, "About me", lines = 8)
    ErrorText(action.error)
    BigButton("Save profile", busy = action.busy, enabled = displayName.isNotBlank()) {
        action.run {
            Api.raw("PATCH", "me", obj("displayName" to displayName, "pronouns" to pronouns, "statusText" to statusText, "bio" to bio))
            Store.say("Profile saved")
        }
    }
}

@Serializable
private data class Sent(val sent: Boolean = false)

@Composable
private fun AccountSettings(me: User) {
    Section("Username") { Soft("@${me.username}", size = 16) }
    if (Store.emailEnabled || Store.email != null) {
        var email by remember { mutableStateOf("") }
        var password by remember { mutableStateOf("") }
        var sentTo by remember { mutableStateOf("") }
        val action = rememberAction()
        val known = Store.email
        Section(
            "Email",
            if (known != null) "$known is confirmed. You can reset your password with it. Leave the new email empty to remove it."
            else "Add an email so you can reset your password if you forget it. Only you can see it.",
        ) {
            Field(email, { email = it }, if (known == null) "Email" else "New email", plain = true, keyboard = KeyboardType.Email, fill = ContentType.EmailAddress)
            Field(password, { password = it }, "Your password", secret = true, fill = ContentType.Password)
            ErrorText(action.error)
            if (sentTo.isNotEmpty()) Text("Check $sentTo for a link to confirm it.")
            BigButton(if (known == null) "Add email" else "Change email", busy = action.busy, enabled = password.isNotEmpty()) {
                action.run {
                    val got: Sent = Api.call("POST", "me/email", obj("email" to email.trim(), "password" to password))
                    sentTo = if (got.sent) email.trim() else ""
                    if (!got.sent) Store.email = null
                    email = ""
                    password = ""
                }
            }
        }
    }
    var current by remember { mutableStateOf("") }
    var next by remember { mutableStateOf("") }
    val action = rememberAction()
    Section("Password") {
        Field(current, { current = it }, "Current password", secret = true, fill = ContentType.Password)
        Field(next, { next = it }, "New password", hint = "At least 8 characters", secret = true, fill = ContentType.NewPassword)
        ErrorText(action.error)
        BigButton("Change password", busy = action.busy, enabled = current.isNotEmpty() && next.length >= 8) {
            action.run {
                Api.raw("POST", "me/password", obj("current" to current, "next" to next))
                current = ""
                next = ""
                Store.say("Password changed. Your other devices were logged out.")
            }
        }
    }
}

@Composable
private fun VoiceSettings() = Section(note = "Changes apply the next time you open Bro app. To choose between the speaker and headphones, use the sound button in a call.") {
    Toggle("Reduce background noise", Store.prefs.noiseSuppression) { Store.prefs = Store.prefs.copy(noiseSuppression = it) }
    Toggle("Cancel echo", Store.prefs.echoCancellation) { Store.prefs = Store.prefs.copy(echoCancellation = it) }
}

/** The licenses ask for this to be shown wherever the sounds are used. */
private class Credit(val use: String, val title: String, val by: String, val id: Int, val cc0: Boolean = false)

private val credits = listOf(
    Credit("Messages", "UI Notify New Message V02", "zenosounds", 885455),
    Credit("Joining a call", "UI Notify Quest Update V03", "zenosounds", 885459),
    Credit("Leaving a call", "UI Notify Quest Update V02", "zenosounds", 885458),
    Credit("Muting, camera off and (higher) sharing ends", "UI Notify New Friend V01", "zenosounds", 885450),
    Credit("Unmuting, camera on and (higher) sharing starts", "UI Notify New Friend V02", "zenosounds", 885451),
    Credit("Ringing", "ringtone2.wav", "lunarrrs", 650311, cc0 = true),
)

@Composable
private fun LookSettings() {
    val prefs = Store.prefs
    val links = LocalUriHandler.current
    var asked by remember { mutableStateOf("") }
    Section("Theme") {
        Tabs(listOf("system" to "System", "dark" to "Dark", "night" to "Night", "light" to "Light"), prefs.theme) { Store.prefs = prefs.copy(theme = it) }
    }
    Section("Sounds", "For messages, calls and muting.") {
        Toggle("Play sounds", prefs.sounds) { Store.prefs = prefs.copy(sounds = it) }
        Toggle("Play them in silent mode", prefs.soundsWhenSilent, enabled = prefs.sounds) { Store.prefs = prefs.copy(soundsWhenSilent = it) }
        SmallButton("Test sound") { Sounds.play(Sound.Message, always = true) }
    }
    Section(
        "Notifications",
        if (Push.available) "For direct messages, mentions, calls and friend requests, even while Bro app is closed."
        else "These work while Bro app is running, such as during a call. Android may stop them a while after you leave the app.",
    ) {
        Toggle("Show notifications", prefs.notifications) { Store.prefs = prefs.copy(notifications = it) }
        SmallButton("Allow notifications on this phone") {
            attempt { asked = if (Alerts.ask()) "This phone can now notify you." else "Notifications are blocked. Allow them in your phone's settings, under Apps." }
        }
        if (asked.isNotEmpty()) Text(asked)
        if (!Alerts.canFillScreen) SmallButton("Show calls on the lock screen") { Alerts.askToFillScreen() }
    }
    Section("Emoji credits") {
        Column {
            LinkButton("Twemoji") { links.openUri("https://github.com/jdecked/twemoji") }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Soft("by Twitter and its contributors, ", size = 13)
                LinkButton("CC BY 4.0") { links.openUri("https://creativecommons.org/licenses/by/4.0/") }
            }
            Soft("Made into a font.", size = 13)
        }
    }
    Section("Sound credits", "From Freesound. Converted to MP3, with the volume adjusted.") {
        for (c in credits) Column {
            Soft(c.use, size = 13)
            LinkButton(c.title) { links.openUri("https://freesound.org/people/${c.by}/sounds/${c.id}/") }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Soft("by ${c.by}, ", size = 13)
                LinkButton(if (c.cc0) "CC0" else "CC BY 4.0") {
                    links.openUri(if (c.cc0) "https://creativecommons.org/publicdomain/zero/1.0/" else "https://creativecommons.org/licenses/by/4.0/")
                }
            }
        }
    }
}

@Serializable
private data class NewBot(val bot: User, val token: String)

@Serializable
private data class Token(val token: String)

@Composable
private fun BotSettings() {
    var username by remember { mutableStateOf("") }
    var displayName by remember { mutableStateOf("") }
    var token by remember { mutableStateOf<Pair<String, String>?>(null) }
    val action = rememberAction()
    val links = LocalUriHandler.current
    val bots = Store.users.values.filter { it.botOwnerId == Store.me?.id && !it.disabled }.sortedBy { it.username }
    Section {
        Soft("A bot is an account your own program controls. It can read and send messages, react, and offer slash commands.", size = 15)
        SmallButton("Read the API docs") { links.openUri("${Session.server}/docs/#bots") }
    }
    token?.let { (name, value) ->
        Section("Token for $name", "Copy it now, because it won't be shown again. Anyone who has it controls the bot.") {
            CopyBox(value)
            SmallButton("Copy token", strong = true) { copy(value, "Token copied") }
        }
    }
    Section("New bot") {
        Field(username, { username = it }, "Username", plain = true)
        Field(displayName, { displayName = it }, "Display name")
        ErrorText(action.error)
        BigButton("Create bot", busy = action.busy, enabled = username.isNotBlank()) {
            action.run {
                val made: NewBot = Api.call("POST", "bots", obj("username" to username.trim(), "displayName" to displayName))
                token = made.bot.displayName to made.token
                username = ""
                displayName = ""
            }
        }
    }
    for (bot in bots) {
        HorizontalDivider(color = C.line)
        Section(bot.displayName) {
            Soft("@${bot.username}")
            ImageField("bots/${bot.id}", "avatarFileId", bot.avatarUrl != null) { Avatar(bot, 56.dp, presence = true) }
            Column {
                for (s in Store.servers.filter { s -> Store.canManage(s.id) && s.members.none { it.userId == bot.id } }) {
                    Line(Ico.Plus, "Add to ${s.name}") {
                        attempt {
                            Api.raw("POST", "servers/${s.id}/bots", obj("botId" to bot.id))
                            Store.say("${bot.displayName} was added")
                        }
                    }
                }
                Line(Ico.Id, "New token", "The old one stops working") {
                    action.run { token = bot.displayName to Api.call<Token>("POST", "bots/${bot.id}/token").token }
                }
                Line(Ico.Trash, "Delete bot", danger = true) {
                    Store.ask("Delete ${bot.displayName}?", "Its token stops working and it leaves every server. Its messages stay.", "Delete bot") { Api.raw("DELETE", "bots/${bot.id}") }
                }
            }
        }
    }
}

@Composable
private fun PeopleSettings() {
    var link by remember { mutableStateOf<Pair<String, String>?>(null) }
    val people = with(Store) { users.values.filter { !it.isBot }.byName() }
    link?.let { (name, url) ->
        Section("Reset link for $name", "Send it to them privately. It works once, for a day.") {
            CopyBox(url)
            SmallButton("Copy reset link", strong = true) { copy(url, "Reset link copied") }
        }
    }
    Soft("Everyone with an account. You're the only one who can see this page.", size = 15)
    Column {
        for (user in people) {
            var menu by remember(user.id) { mutableStateOf(false) }
            PersonRow(user, "@${user.username}${if (user.disabled) ", turned off" else ""}") {
                if (user.id != Store.me?.id) Box {
                    IconButton(Ico.More, "Options for ${user.displayName}") { menu = true }
                    val path = "admin/users/${user.id}"
                    Menu(menu, { menu = false }, if (user.disabled) listOf(MenuItem(Ico.Check, "Turn account on") { attempt { Api.raw("PATCH", path, obj("disabled" to false)) } }) else listOf(
                        MenuItem(Ico.Link, "Reset password") {
                            attempt { link = user.displayName to "${Session.server}/app/#/reset/${Api.call<Token>("POST", "$path/reset").token}" }
                        },
                        MenuItem(Ico.Close, "Turn off account", danger = true) {
                            Store.ask("Turn off ${user.displayName}'s account?", "They'll be logged out everywhere, and their bots will stop. You can turn it back on.", "Turn off account") {
                                Api.raw("PATCH", path, obj("disabled" to true))
                            }
                        },
                    ))
                }
            }
        }
    }
}

@Composable
private fun StorageSettings() {
    var info by remember { mutableStateOf<StorageInfo?>(null) }
    val action = rememberAction()
    LaunchedEffect(Unit) { action.run { info = Api.get("admin/storage") } }
    ErrorText(action.error)
    val now = info
    if (now == null) {
        if (action.error == null) Spinner()
        return
    }
    fun save(new: StorageInfo) {
        info = new
        attempt { Api.raw("PATCH", "admin/storage", obj("cleanupDays" to new.cleanupDays, "cleanupMinMb" to new.cleanupMinMb)) }
    }
    Section("IDrive e2", now.imageHost?.let { "Another ${now.imageHostCount} images are on $it and don't count towards this." }) {
        now.imageHostProblem?.let { ErrorText("${now.imageHost} is refusing new images, so they're saved here instead. It said: $it") }
        LinearProgressIndicator({ (now.usedBytes / maxOf(1.0, now.limitBytes)).toFloat().coerceIn(0f, 1f) }, Modifier.fillMaxWidth(), color = C.go, trackColor = C.field)
        Text("${formatBytes(now.usedBytes)} of ${formatBytes(now.limitBytes)} used by ${now.fileCount} files.")
    }
    Section("Automatic clean-up", "Runs once a day. Messages stay, but their deleted files can't be recovered.") {
        Choice("Delete old files", listOf(0 to "Never", 30 to "After 30 days", 90 to "After 90 days", 180 to "After 6 months", 365 to "After a year"), now.cleanupDays) { save(now.copy(cleanupDays = it)) }
        Choice("Only files bigger than", listOf(0 to "Any size", 5 to "5 MB", 10 to "10 MB", 25 to "25 MB"), now.cleanupMinMb, enabled = now.cleanupDays != 0) { save(now.copy(cleanupMinMb = it)) }
    }
}

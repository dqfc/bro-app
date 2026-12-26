package app.bro.client.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.bro.client.Api
import app.bro.client.Invite
import app.bro.client.InviteInfo
import app.bro.client.Server
import app.bro.client.Session
import app.bro.client.Store
import app.bro.client.errorText
import app.bro.client.escaped
import app.bro.client.unlessCancelled
import app.bro.client.waitFor
import kotlinx.serialization.Serializable
import androidx.compose.ui.text.style.TextAlign
import java.net.URI

private val hidden = Regex("""```[\s\S]*?```|`[^`\n]+`|\|\|[\s\S]+?\|\|""")
private val inviteLink = Regex("""https?://([^/\s<>]+)/app/?#/invite/([\w-]+)""", RegexOption.IGNORE_CASE)

/** The codes of any invites to this Bro app in a message, once each. Links inside code and spoilers are left alone. */
fun invitesIn(text: String): List<String> {
    if ("#/invite/" !in text) return emptyList()
    val host = runCatching { URI(Session.server).authority }.getOrNull() ?: return emptyList()
    return inviteLink.findAll(text.replace(hidden, " ")).filter { it.groupValues[1].equals(host, ignoreCase = true) }
        .map { it.groupValues[2] }.distinct().take(3).toList()
}

@Serializable
private data class Joined(val serverId: String)

/** Joins and opens the server. */
suspend fun joinInvite(code: String) = showServer(Api.call<Joined>("POST", "invites/${escaped(code)}/join").serverId)

suspend fun showServer(id: String) {
    waitFor { Store.server(id) != null }
    Store.closed()
    Store.selectServer(id)
    Store.sheet = null
}

/** What's known about an invite so far. */
private class Lookup(val info: InviteInfo? = null, val error: String? = null) {
    // A server you're in is always up to date, so prefer that.
    val server get() = Store.server(info?.serverId)
    val name get() = server?.name ?: info?.serverName ?: ""
    val icon get() = server.let { if (it == null) info?.iconUrl else it.iconUrl }
    val members get() = (server?.members?.size ?: info?.memberCount ?: 0).let { if (it == 1) "1 member" else "$it members" }
}

// Kept for a minute, so scrolling past a card doesn't ask again.
private val known = HashMap<String, Pair<Long, Lookup>>()

@Composable
private fun rememberInvite(code: String): Lookup {
    fun saved() = known[code]?.takeIf { System.currentTimeMillis() - it.first < 60_000 }?.second
    var lookup by remember(code) { mutableStateOf(saved() ?: Lookup()) }
    LaunchedEffect(code) {
        if (saved() != null) return@LaunchedEffect
        lookup = try {
            Lookup(Api.get("invites/${escaped(code)}")).also { known[code] = System.currentTimeMillis() to it }
        } catch (e: Exception) {
            Lookup(error = errorText(e.unlessCancelled()))
        }
    }
    return lookup
}

/** Shown under a message with an invite link in it. */
@Composable
fun InviteCard(code: String) {
    val lookup = rememberInvite(code)
    val action = rememberAction()
    val info = lookup.info
    Row(
        Modifier.widthIn(max = 360.dp).fillMaxWidth().heightIn(min = 68.dp).clip(RoundedCornerShape(14.dp)).background(C.field).padding(12.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
    ) {
        if (info != null) Picture(info.serverId, lookup.name, lookup.icon, 44.dp)
        else Box(Modifier.size(44.dp).clip(RoundedCornerShape(16.dp)).background(C.line))
        Column(Modifier.weight(1f)) {
            Bold(if (info != null) lookup.name else if (lookup.error != null) "Invite not available" else "Loading invite")
            val note = action.error ?: lookup.error ?: if (info != null) "Server invite, ${lookup.members}" else "Server invite"
            Text(note, color = if (action.error == null) C.soft else C.dangerText, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (info != null) {
            val joined = lookup.server != null
            Box(
                Modifier.heightIn(min = 40.dp).clip(RoundedCornerShape(10.dp)).background(if (joined) C.line else C.go)
                    .clickable(enabled = !action.busy) { action.run { if (joined) showServer(info.serverId) else joinInvite(code) } }.padding(horizontal = 16.dp),
                Alignment.Center,
            ) { Text(if (joined) "Open" else if (action.busy) "Joining" else "Join", color = if (joined) C.ink else C.goInk, fontSize = 15.sp, fontWeight = FontWeight.SemiBold) }
        }
    }
}

/** Asks before joining, for when an invite link is pressed. */
@Composable
fun JoinServer(code: String) {
    val lookup = rememberInvite(code)
    val action = rememberAction()
    val info = lookup.info
    if (info == null) {
        if (lookup.error != null) ErrorText(lookup.error) else Spinner()
        return
    }
    val joined = lookup.server != null
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(6.dp), Alignment.CenterHorizontally) {
        Picture(info.serverId, lookup.name, lookup.icon, 76.dp)
        Text(lookup.name, fontSize = 22.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
        val note = if (joined) "You're already in this server" else if (info.inviter != null) "Invited by ${info.inviter}, ${lookup.members}" else lookup.members
        Text(note, color = C.soft, textAlign = TextAlign.Center)
    }
    ErrorText(action.error)
    BigButton(if (joined) "Open server" else "Join server", busy = action.busy) { action.run { if (joined) showServer(info.serverId) else joinInvite(code) } }
}

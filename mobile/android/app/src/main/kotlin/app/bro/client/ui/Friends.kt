package app.bro.client.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.bro.client.Api
import app.bro.client.Friend
import app.bro.client.FriendState
import app.bro.client.Sheet
import app.bro.client.Store
import app.bro.client.User
import app.bro.client.attempt
import app.bro.client.obj

private enum class FriendsTab(val label: String) { Online("Online"), All("All Friends"), Send("Send Request") }

/** What the direct messages area shows when no conversation is open. */
@Composable
fun FriendsScreen(back: (() -> Unit)?) {
    var tab by rememberSaveable { mutableStateOf(FriendsTab.Online) }
    val all = Store.people(FriendState.Friend)
    val online = all.filter { it.id in Store.presence }
    val incoming = Store.people(FriendState.Incoming)
    val outgoing = Store.people(FriendState.Outgoing)
    val shown = if (tab == FriendsTab.Online) online else all

    Column(Modifier.fillMaxSize().background(C.page)) {
        TopBar("Friends", back)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp), Arrangement.spacedBy(20.dp)) {
            Tabs(FriendsTab.entries.map { it to it.label }, tab) { tab = it }
            if (tab == FriendsTab.Send) SendForm()
            if (incoming.isNotEmpty()) Section(if (incoming.size == 1) "Friend request" else "Friend requests") {
                for (user in incoming) PersonRow(user, "@${user.username}", presence = false, click = { Store.sheet = Sheet.Profile(user.id) }) {
                    IconButton(Ico.Close, "Decline ${user.displayName}", back = C.field, size = 42.dp) { attempt { Store.removeFriend(user.id) } }
                    IconButton(Ico.Check, "Accept ${user.displayName}", tint = C.goInk, back = C.go, size = 42.dp) { attempt { Store.addFriend(user.id) } }
                }
            }
            if (tab == FriendsTab.Send) {
                if (outgoing.isNotEmpty()) Section("Waiting for an answer") {
                    for (user in outgoing) PersonRow(user, "@${user.username}", presence = false, click = { Store.sheet = Sheet.Profile(user.id) }) {
                        SmallButton("Cancel") { attempt { Store.removeFriend(user.id) } }
                    }
                }
            } else if (shown.isNotEmpty()) {
                Column { for (user in shown) FriendRow(user, tab == FriendsTab.All) }
            } else if (all.isNotEmpty()) {
                Empty(Ico.People, "Nobody's online", "Your friends show up here when they're around.")
            } else if (incoming.isEmpty()) {
                Empty(Ico.People, "No friends yet", "Send someone a request to get started.") {
                    SmallButton("Send Request", strong = true) { tab = FriendsTab.Send }
                }
            }
        }
    }
}

@Composable
private fun FriendRow(user: User, removable: Boolean) =
    PersonRow(user, user.statusText.ifEmpty { Store.status(user.id).label }, click = { Store.sheet = Sheet.Profile(user.id) }) {
        if (!user.disabled) IconButton(Ico.Chat, "Message ${user.displayName}", tint = C.soft) { attempt { Store.openDm(listOf(user.id)) } }
        if (removable) IconButton(Ico.RemovePerson, "Remove ${user.displayName}", tint = C.soft) {
            Store.ask("Remove ${user.displayName}?", "You can still message each other, and you can send another request later.", "Remove friend") { Store.removeFriend(user.id) }
        }
    }

@Composable
private fun SendForm() {
    var name by remember { mutableStateOf("") }
    val action = rememberAction()
    val send = {
        action.run {
            val friend: Friend = Api.call("POST", "friends", obj("username" to name.trim().removePrefix("@")))
            val who = Store.users[friend.userId]?.displayName ?: name
            Store.say(if (friend.state == FriendState.Friend) "You and $who are now friends" else "Request sent to $who")
            name = ""
        }
    }
    Section {
        Field(name, { name = it }, "Their username", plain = true, done = send)
        ErrorText(action.error)
        BigButton("Send Request", busy = action.busy, enabled = name.isNotBlank(), run = send)
    }
}

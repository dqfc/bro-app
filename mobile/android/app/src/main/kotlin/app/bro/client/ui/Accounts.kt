package app.bro.client.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import app.bro.client.Sheet
import app.bro.client.Store

/** Everyone signed in on this phone, to switch between. */
@Composable
fun Accounts() {
    Column {
        for (account in Store.accounts) {
            val here = account.id == Store.me?.id
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp))
                    .clickable { if (here) Store.sheet = null else Store.login(account.token) }.padding(6.dp),
                Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
            ) {
                Picture(account.id, account.displayName, account.avatarUrl, 40.dp)
                Column(Modifier.weight(1f)) {
                    Bold(account.displayName)
                    Soft("@${account.username}", size = 13)
                }
                if (here) Icon(Ico.Check, "In use", Modifier.size(22.dp), tint = C.accentText)
            }
        }
        Line(Ico.Plus, "Add an account") { Store.sheet = Sheet.AddAccount }
    }
    Soft("You stay logged in to all of these on this phone. Notifications come from the one you're using.", size = 13)
}

@Composable
fun AddAccount() {
    var create by remember { mutableStateOf(true) }
    var username by remember { mutableStateOf("") }
    var displayName by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    val action = rememberAction()
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SmallButton("Create new", strong = create) { create = true }
        SmallButton("Log in", strong = !create) { create = false }
    }
    Field(username, { username = it }, "Username", plain = true, fill = if (create) ContentType.NewUsername else ContentType.Username)
    if (create) Field(displayName, { displayName = it }, "Display name", hint = "What everyone sees. You can change it later.")
    Field(password, { password = it }, "Password", hint = if (create) "At least 8 characters" else null, secret = true, fill = if (create) ContentType.NewPassword else ContentType.Password)
    ErrorText(action.error)
    BigButton(if (create) "Create account" else "Log in", busy = action.busy) {
        action.run {
            if (create) enter("auth/register", "username" to username.trim(), "displayName" to displayName, "password" to password)
            else enter("auth/login", "username" to username.trim(), "password" to password)
        }
    }
}

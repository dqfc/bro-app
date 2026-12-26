package app.bro.client.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import app.bro.client.Api
import app.bro.client.Session
import app.bro.client.Store
import app.bro.client.obj
import kotlinx.serialization.Serializable

/** Accepts a whole invite link or just the code. */
fun inviteCode(text: String): String = Regex("""#/invite/([\w-]+)""").find(text)?.groupValues?.get(1) ?: text.trim()

@Serializable
private data class ServerStatus(val needsSetup: Boolean, val setupReady: Boolean, val emailEnabled: Boolean = false)

@Serializable
private data class TokenReply(val token: String)

private enum class Mode { Login, Register, Forgot }

@Composable
fun AuthScreen() {
    var hasServer by remember { mutableStateOf(Session.server.isNotEmpty()) }
    var status by remember { mutableStateOf<ServerStatus?>(null) }
    var mode by rememberSaveable { mutableStateOf(Mode.Login) }
    val action = rememberAction()
    val check = { action.run { status = Api.get("auth/status") } }
    LaunchedEffect(hasServer) { if (hasServer && status == null) check() }
    BackHandler(mode != Mode.Login) { mode = Mode.Login }

    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 440.dp).fillMaxWidth().padding(24.dp).padding(top = 24.dp), Arrangement.spacedBy(16.dp)) {
            Logo(64)
            val now = status
            when {
                !hasServer -> ServerAddress {
                    status = null
                    hasServer = true
                }
                now == null && action.error != null -> {
                    Heading("Bro app", action.error)
                    BigButton("Try again") { check() }
                    LinkButton("Change server address") {
                        action.error = null
                        hasServer = false
                    }
                }
                now == null -> {
                    Heading("Bro app", "Connecting")
                    Spinner()
                }
                now.needsSetup && now.setupReady -> SetupForm()
                now.needsSetup -> {
                    Heading("Almost there", "Add OWNER_SETUP_CODE to your GitHub secrets, run the Deploy workflow again, then try again.")
                    BigButton("Try again", busy = action.busy) { check() }
                }
                mode == Mode.Login -> LoginForm { mode = it }
                mode == Mode.Register -> RegisterForm { mode = it }
                else -> ForgotForm(now.emailEnabled) { mode = it }
            }
        }
    }
}

@Composable
private fun Heading(title: String, text: String? = null) = Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Bold(title, size = 27, lines = 3)
    if (text != null) Soft(text, size = 16)
}

private suspend fun enter(path: String, vararg body: Pair<String, Any?>) {
    val reply: TokenReply = Api.call("POST", path, obj(*body))
    Store.login(reply.token)
}

@Composable
private fun LoginForm(go: (Mode) -> Unit) {
    var username by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    val action = rememberAction()
    val submit = { action.run { enter("auth/login", "username" to username.trim(), "password" to password) } }
    Heading("Log in to Bro app")
    Field(username, { username = it }, "Username", plain = true, fill = ContentType.Username)
    Field(password, { password = it }, "Password", secret = true, fill = ContentType.Password, done = submit)
    ErrorText(action.error)
    BigButton("Log in", busy = action.busy, run = submit)
    Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
        LinkButton("Forgot password?") { go(Mode.Forgot) }
        LinkButton("I have an invite") { go(Mode.Register) }
    }
}

@Composable
private fun RegisterForm(go: (Mode) -> Unit) {
    var invite by rememberSaveable { mutableStateOf("") }
    var username by rememberSaveable { mutableStateOf("") }
    var displayName by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    val action = rememberAction()
    Heading("Join Bro app", "You need an invite to join. Ask whoever runs your server for one.")
    Field(invite, { invite = it }, "Invite link or code", plain = true)
    Field(username, { username = it }, "Username", plain = true, fill = ContentType.NewUsername)
    Field(displayName, { displayName = it }, "Display name", hint = "What everyone sees. You can change it later.")
    Field(password, { password = it }, "Password", hint = "At least 8 characters", secret = true, fill = ContentType.NewPassword)
    ErrorText(action.error)
    BigButton("Create account", busy = action.busy) {
        action.run { enter("auth/register", "invite" to inviteCode(invite), "username" to username.trim(), "displayName" to displayName, "password" to password) }
    }
    LinkButton("I already have an account") { go(Mode.Login) }
}

@Composable
private fun SetupForm() {
    var code by remember { mutableStateOf("") }
    var username by rememberSaveable { mutableStateOf("") }
    var displayName by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    val action = rememberAction()
    Heading("Set up Bro app", "This creates the owner account. Everyone else joins with an invite from you.")
    Field(code, { code = it }, "Setup code", hint = "The OWNER_SETUP_CODE you saved in GitHub", secret = true)
    Field(username, { username = it }, "Username", plain = true, fill = ContentType.NewUsername)
    Field(displayName, { displayName = it }, "Display name")
    Field(password, { password = it }, "Password", hint = "At least 8 characters", secret = true, fill = ContentType.NewPassword)
    ErrorText(action.error)
    BigButton("Create owner account", busy = action.busy) {
        action.run { enter("auth/setup", "code" to code, "username" to username.trim(), "displayName" to displayName, "password" to password) }
    }
}

@Composable
private fun ForgotForm(emailEnabled: Boolean, go: (Mode) -> Unit) {
    var account by rememberSaveable { mutableStateOf("") }
    var sent by rememberSaveable { mutableStateOf(false) }
    val action = rememberAction()
    Heading(
        if (sent) "Check your email" else "Reset your password",
        when {
            !emailEnabled -> "Ask the app owner for a reset link. They can make one in Settings, under People."
            sent -> "If that account has a confirmed email, a reset link is on its way. No email on your account? Ask the app owner for a link."
            else -> "We'll email a reset link to the address on your account."
        },
    )
    if (emailEnabled && !sent) {
        Field(account, { account = it }, "Username or email", plain = true, fill = ContentType.Username)
        ErrorText(action.error)
        BigButton("Send reset link", busy = action.busy) {
            action.run {
                Api.raw("POST", "auth/forgot", obj("account" to account.trim()))
                sent = true
            }
        }
    }
    LinkButton("Back to log in") { go(Mode.Login) }
}

@Composable
private fun ServerAddress(done: () -> Unit) {
    var address by rememberSaveable { mutableStateOf(Session.server) }
    val action = rememberAction()
    Heading("Connect to your server", "Enter the address of your Bro app website.")
    Field(address, { address = it }, "Address", hint = "Such as bro-app.yourname.workers.dev", plain = true, keyboard = KeyboardType.Uri)
    ErrorText(action.error)
    BigButton("Connect", busy = action.busy) {
        action.run {
            Session.setServer(address)
            done()
        }
    }
}

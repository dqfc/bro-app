package app.bro.client.ui

import android.graphics.Bitmap
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import app.bro.client.CropBox
import app.bro.client.Files
import app.bro.client.PickedFile

/** Picks part of a picture. With `locked`, the box keeps the shape of `width` and `height`. The result fits inside them. */
@Composable
fun Crop(picked: PickedFile, width: Int = 4096, height: Int = 4096, locked: Boolean = false, start: CropBox? = null, close: () -> Unit, done: (PickedFile, CropBox) -> Unit) {
    val action = rememberAction()
    var image by remember { mutableStateOf<Bitmap?>(null) }
    var unreadable by remember { mutableStateOf(false) }
    var box by remember { mutableStateOf(start ?: CropBox()) }
    val shown = image
    val ratio = if (locked && shown != null) width.toFloat() / height * shown.height / shown.width else null

    LaunchedEffect(picked) {
        val read = Files.view(picked)
        unreadable = read == null
        if (read != null && start == null && locked) box = CropBox.centred(width.toFloat() / height * read.height / read.width)
        image = read
    }

    Dialog(close, DialogProperties(usePlatformDefaultWidth = false)) {
        Column(Modifier.fillMaxSize().background(Color.Black)) {
            Row(Modifier.fillMaxWidth().padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(Ico.Close, "Cancel", tint = Color.White, run = close)
                Bold("Crop picture", Modifier.weight(1f), 18, Color.White)
            }
            BoxWithConstraints(Modifier.weight(1f).fillMaxWidth().padding(24.dp), Alignment.Center) {
                if (unreadable) Text("That picture couldn't be opened", color = Color.White)
                if (shown != null) {
                    val scale = minOf(maxWidth.value / shown.width, maxHeight.value / shown.height)
                    Box(
                        Modifier.size((shown.width * scale).dp, (shown.height * scale).dp).pointerInput(shown, ratio) {
                            var from = box
                            var total = Offset.Zero
                            var corner: CropBox.Corner? = null
                            var holding = false
                            detectDragGestures(
                                onDragStart = { at ->
                                    from = box
                                    total = Offset.Zero
                                    val reach = 40.dp.toPx()
                                    val near = CropBox.Corner.entries.minBy { (it.at(box, size.width, size.height) - at).getDistance() }
                                    corner = near.takeIf { (it.at(box, size.width, size.height) - at).getDistance() < reach }
                                    val x = at.x / size.width
                                    val y = at.y / size.height
                                    holding = corner != null || (x in box.x..box.x + box.w && y in box.y..box.y + box.h)
                                },
                            ) { change, amount ->
                                change.consume()
                                total += amount
                                if (!holding) return@detectDragGestures
                                val dx = total.x / size.width
                                val dy = total.y / size.height
                                val held = corner
                                box = if (held == null) from.moved(dx, dy) else from.dragged(held, dx, dy, ratio, 56.dp.toPx() / size.width)
                            }
                        },
                    ) {
                        Image(shown.asImageBitmap(), "Picture to crop", Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds)
                        Canvas(Modifier.fillMaxSize()) {
                            val at = Offset(box.x * size.width, box.y * size.height)
                            val part = Size(box.w * size.width, box.h * size.height)
                            val shade = Color.Black.copy(alpha = 0.65f)
                            drawRect(shade, Offset.Zero, Size(size.width, at.y))
                            drawRect(shade, Offset(0f, at.y + part.height), Size(size.width, (size.height - at.y - part.height).coerceAtLeast(0f)))
                            drawRect(shade, Offset(0f, at.y), Size(at.x, part.height))
                            drawRect(shade, Offset(at.x + part.width, at.y), Size((size.width - at.x - part.width).coerceAtLeast(0f), part.height))
                            drawRect(Color.White, at, part, style = Stroke(2.dp.toPx()))
                            for (corner in CropBox.Corner.entries) {
                                drawCircle(Color.White, 9.dp.toPx(), corner.at(box, size.width.toInt(), size.height.toInt()))
                            }
                        }
                    }
                }
            }
            Column(Modifier.padding(16.dp), Arrangement.spacedBy(8.dp)) {
                ErrorText(action.error)
                if (!locked) SmallButton("Whole picture", Modifier.fillMaxWidth()) { box = CropBox() }
                BigButton("Use picture", busy = action.busy, enabled = shown != null) {
                    action.run {
                        val file = Files.cut(picked, box, width, height)
                        done(file, box)
                    }
                }
            }
        }
    }
}

private fun CropBox.Corner.at(box: CropBox, width: Int, height: Int) =
    Offset((if (left) box.x else box.x + box.w) * width, (if (top) box.y else box.y + box.h) * height)

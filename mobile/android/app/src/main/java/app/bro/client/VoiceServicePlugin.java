package app.bro.client;

import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Lets the web app say when a call starts and ends. */
@CapacitorPlugin(name = "VoiceService")
public class VoiceServicePlugin extends Plugin {

    @PluginMethod
    public void start(PluginCall call) {
        Context context = getContext();
        Intent intent = new Intent(context, VoiceCallService.class);
        intent.putExtra(VoiceCallService.EXTRA_TITLE, call.getString("title", ""));
        try {
            ContextCompat.startForegroundService(context, intent);
            call.resolve();
        } catch (RuntimeException e) {
            // Android refuses this when the app isn't on screen.
            call.reject("Couldn't keep the call running in the background", e);
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), VoiceCallService.class));
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        getContext().stopService(new Intent(getContext(), VoiceCallService.class));
    }
}

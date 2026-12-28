package com.pulso.app;

import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Bundle;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

// El plugin DeviceMusic (música local del teléfono, MediaStore) y
// PulsoPermissions (actividad física y notificaciones) viven en el
// código de la propia app, no en node_modules, así que `cap sync`
// no los registra solos: hay que registrarlos aquí antes de
// super.onCreate (bridgeBuilder ya existe como campo de BridgeActivity).
public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(DeviceMusicPlugin.class);
        registerPlugin(PulsoPermissionsPlugin.class);
        registerPlugin(StepCounterPlugin.class);
        registerPlugin(PulsoAudioPlugin.class);
        registerPlugin(PulsoPowerPlugin.class);
        super.onCreate(savedInstanceState);
        // Fondo de arranque según tema del sistema, igual que el
        // splash nativo (values/values-night): marfil en claro y
        // ciruela en oscuro, sin destello del color contrario
        // mientras la WebView pinta el primer frame. La web aplica
        // después el tema guardado en la app (src/lib/theme.ts).
        boolean night = (getResources().getConfiguration().uiMode
                & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int bootColor = Color.parseColor(night ? "#1E141D" : "#FFF9F0");
        getWindow().getDecorView().setBackgroundColor(bootColor);
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().setBackgroundColor(bootColor);
        }
    }
}

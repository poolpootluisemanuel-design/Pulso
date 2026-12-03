// Plugin nativo mínimo para leer si el ahorro de energía de Android
// está activado (PowerManager.isPowerSaveMode), para el banner de
// Entrenar/Explorar. Sin esto PULSO no puede saberlo y el banner
// sería solo informativo. ~30 líneas, cero dependencias.
// - Registro: MainActivity llama registerPlugin(PulsoPowerPlugin.class)
//   antes de super.onCreate, igual que StepCounterPlugin.
package com.pulso.app;

import android.content.Context;
import android.os.PowerManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "PulsoPower")
public class PulsoPowerPlugin extends Plugin {

    @PluginMethod
    public void isPowerSaveMode(PluginCall call) {
        boolean on = false;
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        if (pm != null) on = pm.isPowerSaveMode();
        JSObject result = new JSObject();
        result.put("powerSave", on);
        call.resolve(result);
    }
}

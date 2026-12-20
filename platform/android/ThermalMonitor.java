package local.reprise.player;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.PowerManager;
import java.util.function.Consumer;

// Both callbacks run on the main thread. Neither signal can lift the other
// restriction, and neither changes the user's own low-power preference.
final class ThermalMonitor extends BroadcastReceiver {
    private final PowerManager power;
    private final Consumer<Boolean> report;
    private boolean registered,closed,saver,hot,limited;
    private Runnable stopThermal=()->{};

    private ThermalMonitor(PowerManager power,Consumer<Boolean> report) {
        this.power=power;
        this.report=report;
    }

    static Runnable watch(Context context,Consumer<Boolean> report) {
        PowerManager power=context.getSystemService(PowerManager.class);
        if(power==null)return ()->{};
        ThermalMonitor state=new ThermalMonitor(power,report);
        try {
            // Only this protected system broadcast. Always re-read system state.
            context.registerReceiver(state,new IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED));
            state.registered=true;
            state.refreshSaver();
        } catch(RuntimeException unavailable) { /* Thermal monitoring still works. */ }
        if(Build.VERSION.SDK_INT>=29) {
            try {state.stopThermal=Modern.listen(power,hot->{
                state.hot=hot;
                state.update();
            });} catch(RuntimeException unavailable) { /* Battery saver still works. */ }
        }
        return ()->{
            if(state.closed)return;
            state.closed=true;
            state.stopThermal.run();
            if(state.registered) {
                try {context.unregisterReceiver(state);}
                catch(RuntimeException unused) { /* Already disconnected. */ }
            }
        };
    }

    @Override public void onReceive(Context context,Intent intent) {
        if(!closed && PowerManager.ACTION_POWER_SAVE_MODE_CHANGED.equals(intent.getAction()))refreshSaver();
    }
    private void refreshSaver() {
        try {saver=power.isPowerSaveMode();}
        catch(RuntimeException unavailable) {return;}
        update();
    }
    private void update() {
        if(closed || limited==(hot||saver))return;
        limited=hot||saver;
        report.accept(limited);
    }

    private static final class Modern {
        static Runnable listen(PowerManager power,Consumer<Boolean> report) {
            PowerManager.OnThermalStatusChangedListener listener=status->
                report.accept(status>=PowerManager.THERMAL_STATUS_MODERATE);
            power.addThermalStatusListener(listener);
            return ()->{
                try {power.removeThermalStatusListener(listener);}
                catch(RuntimeException unused) { /* Already disconnected. */ }
            };
        }
    }
}

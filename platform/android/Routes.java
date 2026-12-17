package local.reprise.player;

import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.MediaRouter2;
import android.os.Build;
import android.os.Handler;
import android.provider.Settings;

// No microphone, Bluetooth scan, pairing, or global volume permission.
final class Routes extends AudioDeviceCallback {
    private final PlayerHost player;
    private final Handler handler;
    private final AudioManager manager;
    private final Runnable pending=this::refresh;
    private String previous="";

    Routes(PlayerHost host,Handler main) {
        player=host;handler=main;
        manager=host.getSystemService(AudioManager.class);
        manager.registerAudioDeviceCallback(this,handler);
    }
    void release(){handler.removeCallbacks(pending);manager.unregisterAudioDeviceCallback(this);}
    @Override public void onAudioDevicesAdded(AudioDeviceInfo[] a){schedule();}
    @Override public void onAudioDevicesRemoved(AudioDeviceInfo[] a){schedule();}
    void schedule(){handler.removeCallbacks(pending);handler.postDelayed(pending,350);}
    void reconnect(){previous="";refresh();}
    void refresh() {
        try {
            AudioDeviceInfo picked=null;
            if (Build.VERSION.SDK_INT>=33) {
                java.util.List<AudioDeviceInfo> list=manager.getAudioDevicesForAttributes(
                    new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build());
                if(!list.isEmpty())picked=list.get(0);
            }
            if(picked==null) for(AudioDeviceInfo d:manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                int type=d.getType();
                if(type==AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || type==AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                    type==AudioDeviceInfo.TYPE_WIRED_HEADSET || type==AudioDeviceInfo.TYPE_USB_HEADSET ||
                    type==AudioDeviceInfo.TYPE_BLE_HEADSET) {picked=d;break;}
            }
            String name="本机扬声器";
            if(picked!=null) {
                int kind=picked.getType();
                if(kind==AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || kind==AudioDeviceInfo.TYPE_BLE_HEADSET ||
                   kind==AudioDeviceInfo.TYPE_BLE_SPEAKER)name="蓝牙 · "+picked.getProductName();
                else if(kind!=AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)name="输出 "+kind+" · "+picked.getProductName();
            }
            if(!name.equals(previous)){previous=name;player.command("route:"+name);}
        } catch(RuntimeException ignored){ /* Use global preferences if device labels are unavailable. */ }
    }
    void choose(PlayerActivity owner) {
        if(owner==null)return;
        try {
            if(Build.VERSION.SDK_INT>=34 && MediaRouter2.getInstance(owner).showSystemOutputSwitcher()) {
                schedule();return;
            }
        } catch(RuntimeException ignored) {}
        try {owner.startActivity(new Intent(Settings.ACTION_SOUND_SETTINGS));}
        catch(RuntimeException ignored){player.command("notice:请从系统媒体面板选择输出设备。");}
    }
}

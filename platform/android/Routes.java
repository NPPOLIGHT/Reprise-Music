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
    private String previous="",speakerState="";
    private Runnable stopWatching;
    private boolean released;

    Routes(PlayerHost host,Handler main) {
        player=host;handler=main;
        manager=host.getSystemService(AudioManager.class);
        manager.registerAudioDeviceCallback(this,handler);
        if(Build.VERSION.SDK_INT>=33)try {
            stopWatching=Watch.start(host,this);
        } catch(RuntimeException ignored) { /* Still refresh on resume and device changes. */ }
    }
    // A paired device can become active without a physical plug/unplug.
    // Keep Android 8-10 from resolving the newer MediaRouter2 callbacks.
    private static final class Watch {
        static Runnable start(PlayerHost host,Routes routes) {
            MediaRouter2 router=MediaRouter2.getInstance(host);
            MediaRouter2.ControllerCallback cb=new MediaRouter2.ControllerCallback() {
                @Override public void onControllerUpdated(MediaRouter2.RoutingController controller) {
                    routes.refresh();
                    routes.schedule();
                }
            };
            router.registerControllerCallback(host.getMainExecutor(),cb);
            return ()->router.unregisterControllerCallback(cb);
        }
    }
    void release(){
        released=true;
        handler.removeCallbacks(pending);
        manager.unregisterAudioDeviceCallback(this);
        if(stopWatching!=null)try {stopWatching.run();} catch(RuntimeException ignored) {}
    }
    @Override public void onAudioDevicesAdded(AudioDeviceInfo[] a){schedule();}
    @Override public void onAudioDevicesRemoved(AudioDeviceInfo[] a){schedule();}
    void schedule(){
        if(released)return;
        handler.removeCallbacks(pending);
        handler.postDelayed(pending,160);
    }
    void reconnect(){previous="";speakerState="";refresh();}
    private void speaker(boolean confirmed) {
        String value=Build.VERSION.SDK_INT<33?"legacy":(confirmed?"on":"off");
        if(!value.equals(speakerState)) {
            speakerState=value;
            player.command("speaker:"+value);
        }
    }
    void refresh() {
        if(released)return;
        try {
            boolean confirmed=false;
            AudioDeviceInfo picked=null;
            if (Build.VERSION.SDK_INT>=33) {
                java.util.List<AudioDeviceInfo> list=manager.getAudioDevicesForAttributes(
                    new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build());
                if(!list.isEmpty())picked=list.get(0);
                confirmed=list.size()==1 && picked!=null &&
                    picked.getType()==AudioDeviceInfo.TYPE_BUILTIN_SPEAKER;
            }
            if(picked==null) for(AudioDeviceInfo d:manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                int type=d.getType();
                if(type==AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || type==AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                    type==AudioDeviceInfo.TYPE_WIRED_HEADSET || type==AudioDeviceInfo.TYPE_USB_HEADSET ||
                    type==AudioDeviceInfo.TYPE_BLE_HEADSET || type==AudioDeviceInfo.TYPE_BLE_SPEAKER) {picked=d;break;}
            }
            // A connected device or a missing label is not proof of routing.
            // The label remains compatible with existing per-output settings.
            if(!confirmed)speaker(false);
            String name=picked==null && Build.VERSION.SDK_INT>=33?"系统默认输出":"本机扬声器";
            // Keep the BLE type separate from the profile key, even when a
            // device switches between LE Audio and A2DP under the same label.
            String prefix="route:";
            if(picked!=null) {
                int kind=picked.getType();
                if(kind==AudioDeviceInfo.TYPE_BLE_HEADSET)prefix="route-headset:";
                else if(kind==AudioDeviceInfo.TYPE_BLE_SPEAKER)prefix="route-speaker:";
                if(kind==AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || kind==AudioDeviceInfo.TYPE_BLE_HEADSET ||
                   kind==AudioDeviceInfo.TYPE_BLE_SPEAKER)name="蓝牙 · "+picked.getProductName();
                else if(kind!=AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)name="输出 "+kind+" · "+picked.getProductName();
            }
            String message=prefix+name;
            if(!message.equals(previous)){previous=message;player.command(message);}
            if(confirmed)speaker(true);
        } catch(RuntimeException ignored){speaker(false);}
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

package local.reprise.testclient;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Intent;
import android.media.AudioManager;
import android.os.Bundle;
import android.os.SystemClock;
import android.webkit.WebView;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

// A same-signer test process for the isolated emulator only. Invoke the
// player's own receiver, without sending a protected system broadcast.
// Tests the app reaction, not a real Bluetooth device or Android routing.
public final class HeadsetProbe extends Instrumentation {
    private WebView web;
    private Object host;
    private Method send;

    @Override public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        start();
    }
    private Object field(Object obj,String name) throws Exception {
        Field f=obj.getClass().getDeclaredField(name);
        f.setAccessible(true);
        return f.get(obj);
    }
    private String js(String expression) throws Exception {
        CountDownLatch latch=new CountDownLatch(1);
        String[] value={null};
        runOnMainSync(()->web.evaluateJavascript(expression,x->{value[0]=x;latch.countDown();}));
        if(!latch.await(7,TimeUnit.SECONDS))throw new AssertionError("WebView callback timeout");
        return value[0];
    }
    private void until(String expression) throws Exception {
        for(int i=0;i<240;i++){
            if("true".equals(js(expression)))return;
            SystemClock.sleep(120);
        }
        throw new AssertionError("Not ready: "+expression);
    }
    private void route(String name) {
        runOnMainSync(()->{
            try {send.invoke(host,"route:"+name);}
            catch(Exception e){throw new AssertionError(e);}
        });
    }
    @Override public void onStart() {
        Bundle result=new Bundle();
        try {
            Intent launch=new Intent(Intent.ACTION_MAIN).setClassName("local.reprise.player",
                    "local.reprise.player.PlayerActivity").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            Activity owner=startActivitySync(launch);
            Class<?> player=owner.getClassLoader().loadClass("local.reprise.player.PlayerHost");
            Method current=player.getDeclaredMethod("current");
            current.setAccessible(true);
            host=current.invoke(null);
            web=(WebView)field(host,"web");
            send=player.getDeclaredMethod("command",String.class);
            send.setAccessible(true);
            until("document.querySelector('#dock')?.getAttribute('aria-busy')==='false'");
            js("document.querySelector('.tabs [data-view=demo]').click()");
            js("document.querySelector('#songs .songButton').click()");
            until("document.body.classList.contains('playing') && document.querySelector('#title').innerText==='潮汐之外'");
            AudioManager system=owner.getSystemService(AudioManager.class);
            for(int i=0;i<50&&!system.isMusicActive();i++)SystemClock.sleep(100);
            if(!system.isMusicActive())throw new AssertionError("No music before the event");
            Service service=(Service)field(host,"service");
            BroadcastReceiver receiver=(BroadcastReceiver)field(service,"noisy");
            runOnMainSync(()->receiver.onReceive(service,new Intent("ignore-test-action")));
            SystemClock.sleep(350);
            if(!system.isMusicActive())throw new AssertionError("Unrelated event stopped playback");
            runOnMainSync(()->receiver.onReceive(service,new Intent(AudioManager.ACTION_AUDIO_BECOMING_NOISY)));
            until("!document.body.classList.contains('playing')");
            SystemClock.sleep(1200);
            if(system.isMusicActive())throw new AssertionError("Output still active after disconnect");
            result.putString("disconnect","PASS: player receiver paused active stream");
            // Use fictional route labels inside this disposable profile. The
            // operating system's volume and physical outputs remain untouched.
            js("document.getElementById('moreTools').click()");
            js("document.getElementById('showEffects').click()");
            route("Test-device-B");
            until("document.getElementById('deviceName').innerText==='Test-device-B'");
            String global=js("document.getElementById('level').value");
            route("Test-device-A");
            until("document.getElementById('deviceName').innerText==='Test-device-A'");
            js("if(!document.getElementById('separate').checked)document.getElementById('separate').click()");
            js("for(const [key,v] of [['level',27],['eq1',-3]]){const e=document.getElementById(key);e.value=v;e.dispatchEvent(new Event('input'))}");
            route("Test-device-B");
            until("document.getElementById('deviceName').innerText==='Test-device-B'");
            if(!global.equals(js("document.getElementById('level').value")))throw new AssertionError("Volume leaked to default");
            route("Test-device-A");
            until("document.getElementById('deviceName').innerText==='Test-device-A'");
            until("document.getElementById('level').value==='27' && document.getElementById('eq1').value==='-3'");
            js("document.getElementById('separate').click()");
            result.putString("preferences","PASS: separate volume and EQ restored, no change to system volume");
            finish(Activity.RESULT_OK,result);
        } catch(Throwable failure) {
            result.putString("failure",failure.toString());
            finish(Activity.RESULT_CANCELED,result);
        }
    }
}

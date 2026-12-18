package local.reprise.player;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import org.json.JSONObject;

// A user-visible media service, active for playback only. The same local
// decoder and sample clock serve both the Activity and the media session.
public final class PlaybackService extends Service {
    private static final int ID = 110;
    private static final String CHANNEL = "reprise.playback";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private PlayerHost player;
    private MediaSession session;
    private AudioManager audio;
    private NotificationManager notifications;
    private AudioFocusRequest request;
    private boolean foreground, ending;
    private final PlaybackFocus focus=new PlaybackFocus();
    private String published="";
    private final Runnable expirePause=() -> endSession();
    private final Runnable deadline=() -> player.command("deadline");
    private long lastDeadline;
    private final BroadcastReceiver noisy=new BroadcastReceiver() {
        @Override public void onReceive(Context context,Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                userPause();
                player.command("pause");
            }
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        player=PlayerHost.shared(this);
        player.serviceAttached(this);
        audio=getSystemService(AudioManager.class);
        notifications=getSystemService(NotificationManager.class);
        NotificationChannel channel=new NotificationChannel(CHANNEL,"余韵播放",NotificationManager.IMPORTANCE_LOW);
        channel.setShowBadge(false);
        notifications.createNotificationChannel(channel);
        AudioAttributes attributes=new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build();
        request=new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(attributes).setWillPauseWhenDucked(true)
                .setOnAudioFocusChangeListener(this::focusChanged,handler).build();
        session=player.controls.session;
        session.setPlaybackToLocal(attributes);
        session.setActive(true);
        IntentFilter filter=new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
        if (Build.VERSION.SDK_INT>=33) registerReceiver(noisy,filter,Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(noisy,filter);
    }

    private void releaseFocus() {
        if (focus.release()) audio.abandonAudioFocusRequest(request);
    }
    private void focusChanged(int change) {
        if (ending || !focus.held) return;
        if (change==AudioManager.AUDIOFOCUS_GAIN) {
            String action=focus.gain(lastDeadline,System.currentTimeMillis());
            if ("deadline".equals(action)) userPause();
            if (action!=null) player.command(action);
        } else if (change<0) {
            if (change==AudioManager.AUDIOFOCUS_LOSS) {
                releaseFocus();
                if (!player.state.optBoolean("playing")) sync();
            } else focus.interrupt(player.state.optBoolean("playing"));
            player.command("pause");
        }
    }
    private PendingIntent commandIntent(String action,int code) {
        Intent intent=new Intent(this,PlaybackService.class).setAction(action);
        return PendingIntent.getService(this,code,intent,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
    }
    private Notification notification(boolean playing,String title,String artist) {
        Intent open=new Intent(this,PlayerActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent content=PendingIntent.getActivity(this,0,open,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this,CHANNEL)
                .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken())
                          .setShowActionsInCompactView(0,1,2))
                .setContentTitle(title).setContentText(artist).setContentIntent(content)
                .setCategory(Notification.CATEGORY_TRANSPORT).setOngoing(playing)
                .setVisibility(Notification.VISIBILITY_PUBLIC).setOnlyAlertOnce(true)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setDeleteIntent(commandIntent("stop",4))
                .addAction(android.R.drawable.ic_media_previous,"上一首",commandIntent("previous",1))
                .addAction(playing?android.R.drawable.ic_media_pause:android.R.drawable.ic_media_play,
                        playing?"暂停":"播放",commandIntent(playing?"pause":"play",2))
                .addAction(android.R.drawable.ic_media_next,"下一首",commandIntent("next",3))
                .build();
    }
    private boolean promote(Notification note) {
        try {
            if (Build.VERSION.SDK_INT>=29)
                startForeground(ID,note,ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            else startForeground(ID,note);
            foreground=true;
            return true;
        } catch (IllegalStateException | SecurityException denied) {
            // Android can reject promotion even after accepting service startup.
            player.command("serviceDenied");
            endSession();
            return false;
        }
    }
    @Override public int onStartCommand(Intent intent,int flags,int id) {
        if (intent!=null && intent.getAction()!=null) {
            String action=intent.getAction();
            if ("toggle".equals(action))action=player.state.optBoolean("playing")?"pause":"play";
            boolean starting="play".equals(action)||"next".equals(action)||"previous".equals(action)||action.startsWith("car:");
            if (!foreground && starting) {
                if (!promote(notification(true,"余韵","正在准备播放"))) return START_NOT_STICKY;
                handler.removeCallbacks(expirePause);
                handler.postDelayed(expirePause,120000);
            }
            if ("pause".equals(action)) userPause();
            player.command(action);
            if ("stop".equals(intent.getAction())) endSession();
        } else {
            if (!promote(notification(true,"余韵","正在播放"))) return START_NOT_STICKY;
            sync();
        }
        return START_NOT_STICKY;
    }
    void userPause() {
        // A paused WebView may not emit a second pause acknowledgement.
        focus.cancelResume();
        if (!player.state.optBoolean("playing")) sync();
    }
    void sync() {
        if (ending) return;
        JSONObject s=player.state;
        boolean play=s.optBoolean("playing");
        boolean mixing=s.optBoolean("mix");
        if (focus.shouldRelease(play,mixing)) releaseFocus();
        boolean interrupted=!play && focus.waiting();
        String title=s.optString("title","余韵");
        String artist=s.optString("artist","");
        long position=s.optLong("position");
        long duration=s.optLong("duration");
        String key=title+"\n"+artist+"\n"+duration+"\n"+play+"\n"+interrupted;
        if (!published.equals(key) || (play && !foreground)) {
            published=key;
            player.widget();
            session.setMetadata(new MediaMetadata.Builder()
                    .putString(MediaMetadata.METADATA_KEY_TITLE,title)
                    .putString(MediaMetadata.METADATA_KEY_ARTIST,artist)
                    .putLong(MediaMetadata.METADATA_KEY_DURATION,duration).build());
            Notification note=notification(play,title,artist);
            handler.removeCallbacks(expirePause);
            if (play) {
                if (!promote(note)) return;
            } else if (interrupted && foreground) {
                // Retain a bounded foreground grace period for calls. Promoting
                // from the background on AUDIOFOCUS_GAIN can be denied.
                notifications.notify(ID,note);
                handler.postDelayed(expirePause,600000);
            } else {
                stopForeground(STOP_FOREGROUND_DETACH);
                foreground=false;
                notifications.notify(ID,note);
                handler.postDelayed(expirePause,120000);
            }
        }
        if (!mixing && play && !focus.held) {
            focus.held=audio.requestAudioFocus(request)==AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
            if (!focus.held) player.command("focusDenied");
        }

        long actions=PlaybackState.ACTION_PLAY_PAUSE|PlaybackState.ACTION_PLAY|PlaybackState.ACTION_PAUSE|
                PlaybackState.ACTION_SKIP_TO_NEXT|PlaybackState.ACTION_SKIP_TO_PREVIOUS|
                PlaybackState.ACTION_SEEK_TO|PlaybackState.ACTION_STOP|PlaybackState.ACTION_PLAY_FROM_MEDIA_ID|PlaybackState.ACTION_PLAY_FROM_SEARCH;
        session.setPlaybackState(new PlaybackState.Builder().setActions(actions)
                .setState(play?PlaybackState.STATE_PLAYING:PlaybackState.STATE_PAUSED,position,play?1f:0f)
                .build());
        long due=s.optLong("deadline");
        if (due!=lastDeadline) {
            handler.removeCallbacks(deadline);
            lastDeadline=due;
            if (due>0) handler.postDelayed(deadline,Math.max(0,due-System.currentTimeMillis()));
        }
    }
    void endSession() {
        if (ending) return;
        ending=true;
        releaseFocus();
        stopForeground(STOP_FOREGROUND_REMOVE);
        notifications.cancel(ID);
        stopSelf();
    }
    @Override public void onDestroy() {
        ending=true;
        handler.removeCallbacksAndMessages(null);
        unregisterReceiver(noisy);
        releaseFocus();
        session.setActive(false);
        PlaybackWidget.show(this,player.state.optString("title","余韵"),"已暂停",false);
        notifications.cancel(ID);
        player.service=null;
        player.releaseIfUnused();
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}

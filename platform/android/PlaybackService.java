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
import android.graphics.Bitmap;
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
    // The outgoing track can publish "paused" immediately before the
    // next load. Hold the service (never audio focus) across this handoff.
    private final Runnable demote=()->{
        if(ending || player.preparing || player.state.optBoolean("playing") || focus.waiting())return;
        stopForeground(STOP_FOREGROUND_DETACH);
        foreground=false;
    };
    private final Runnable abandonEmpty=()->{
        if(!player.preparing && !player.state.has("mediaId"))endSession();
    };
    boolean active(){return !ending;}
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
    private Notification notification(boolean playing,String title,String artist,String album,Bitmap art) {
        Notification.Builder note=new Notification.Builder(this,CHANNEL)
                .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken())
                          .setShowActionsInCompactView(0,1,2))
                .setContentTitle(title).setContentText(artist).setContentIntent(player.controls.open)
                .setShowWhen(false)
                .setCategory(Notification.CATEGORY_TRANSPORT).setOngoing(playing)
                .setVisibility(Notification.VISIBILITY_PUBLIC).setOnlyAlertOnce(true)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setDeleteIntent(commandIntent("stop",4))
                .addAction(android.R.drawable.ic_media_previous,"上一首",commandIntent("previous",1))
                .addAction(playing?android.R.drawable.ic_media_pause:android.R.drawable.ic_media_play,
                        playing?"暂停":"播放",commandIntent(playing?"pause":"play",2))
                .addAction(android.R.drawable.ic_media_next,"下一首",commandIntent("next",3));
        if(!album.isEmpty())note.setSubText(album);
        if(art!=null)note.setLargeIcon(art);
        return note.build();
    }

    // Android 13+ and Bluetooth controllers primarily use the session.
    // Older system cards read the same fields from the MediaStyle notification.
    private Notification card(JSONObject s,Bitmap image) {
        String title=s.optString("title","余韵"),artist=s.optString("artist"),album=s.optString("album");
        MediaMetadata.Builder metadata=new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_MEDIA_ID,s.optString("mediaId"))
                .putString(MediaMetadata.METADATA_KEY_TITLE,title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST,artist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM,album)
                .putLong(MediaMetadata.METADATA_KEY_DURATION,Math.max(0,s.optLong("duration")));
        if(image!=null)metadata.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART,image)
                .putBitmap(MediaMetadata.METADATA_KEY_ART,image);
        session.setMetadata(metadata.build());
        return notification(s.optBoolean("playing"),title,artist,album,image);
    }

    private Notification card(JSONObject s) {
        Bitmap image=player.controls.artwork.image();
        if(image!=null)try {return card(s,image);}
        catch(RuntimeException incompatible){ /* retain text controls without artwork */ }
        return card(s,null);
    }

    // A late thumbnail must not rewind the session clock, acquire focus,
    // restart a stopped service or extend a pause/call timeout.
    void artworkChanged() {
        if(ending || published.isEmpty())return;
        try {notifications.notify(ID,card(player.state));}
        catch(RuntimeException unavailable){ /* optional card refresh */ }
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
    void preparing() {
        if(ending)return;
        handler.removeCallbacks(abandonEmpty);
        handler.removeCallbacks(demote);
        handler.removeCallbacks(expirePause);
        if (player.state.optBoolean("playing") && foreground)return;
        // Expose pause immediately. Android 13+ derives its buttons from
        // the session, even if the old notification still shows Play.
        published="";
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PAUSE|PlaybackState.ACTION_STOP|
                    PlaybackState.ACTION_SKIP_TO_NEXT|PlaybackState.ACTION_SKIP_TO_PREVIOUS)
                .setState(PlaybackState.STATE_BUFFERING,PlaybackState.PLAYBACK_POSITION_UNKNOWN,0f)
                .build());
        Notification note=notification(true,"余韵","正在准备播放","",null);
        if(!foreground)promote(note);
        else try {notifications.notify(ID,note);} catch(RuntimeException ignored) {}
    }
    void preparationFinished() {
        if(ending || player.state.optBoolean("playing"))return;
        if(!player.state.has("mediaId")) {
            handler.removeCallbacks(abandonEmpty);
            handler.postDelayed(abandonEmpty,1500);
            return;
        }
        published="";
        sync();
    }
    @Override public int onStartCommand(Intent intent,int flags,int id) {
        if (intent!=null && intent.getAction()!=null) {
            String action=intent.getAction();
            if ("toggle".equals(action))action=player.preparing || player.state.optBoolean("playing")?"pause":"play";
            boolean starting="play".equals(action)||"next".equals(action)||"previous".equals(action)||action.startsWith("car:");
            if(starting){handler.removeCallbacks(demote);handler.removeCallbacks(abandonEmpty);}
            if (!foreground && starting) {
                if (!promote(notification(true,"余韵","正在准备播放","",null))) return START_NOT_STICKY;
                handler.removeCallbacks(expirePause);
                handler.postDelayed(expirePause,120000);
            }
            if ("pause".equals(action)) userPause();
            player.command(action);
            if ("stop".equals(intent.getAction())) endSession();
        } else {
            if (player.preparing && !player.state.optBoolean("playing")) preparing();
            else {
                if (!promote(notification(true,"余韵","正在播放","",null))) return START_NOT_STICKY;
                if(!player.state.has("mediaId"))preparationFinished();
                else sync();
            }
        }
        return START_NOT_STICKY;
    }
    void userPause() {
        // A paused WebView may not emit a second pause acknowledgement.
        focus.cancelResume();
        if (!player.state.optBoolean("playing")) sync();
    }
    boolean canOutput() {
        return !ending && foreground && player.state.optBoolean("playing") &&
                (player.state.optBoolean("mix") || (focus.held && !focus.waiting()));
    }
    void sync() {
        if (ending) return;
        JSONObject s=player.state;
        boolean play=s.optBoolean("playing");
        if(!play && player.preparing) {
            if(!focus.waiting())releaseFocus();
            preparing();
            return;
        }
        if(play)handler.removeCallbacks(demote);
        boolean mixing=s.optBoolean("mix");
        if (focus.shouldRelease(play,mixing)) releaseFocus();
        boolean interrupted=!play && focus.waiting();
        long duration=Math.max(0,s.optLong("duration"));
        long position=Math.max(0,s.optLong("position"));
        if(duration>0)position=Math.min(duration,position);
        String key=s.optString("mediaId")+"\n"+s.optString("title")+"\n"+s.optString("artist")+"\n"+
                s.optString("album")+"\n"+duration+"\n"+play+"\n"+interrupted;
        if (!published.equals(key) || (play && !foreground)) {
            published=key;
            player.widget();
            Notification note=card(s);
            handler.removeCallbacks(expirePause);
            if (play) {
                if (!promote(note)) return;
            } else if (interrupted && foreground) {
                // Retain a bounded foreground grace period for calls. Promoting
                // from the background on AUDIOFOCUS_GAIN can be denied.
                notifications.notify(ID,note);
                handler.postDelayed(expirePause,600000);
            } else {
                handler.removeCallbacks(demote);
                if(foreground)handler.postDelayed(demote,1500);
                notifications.notify(ID,note);
                handler.postDelayed(expirePause,120000);
            }
        }
        if (!mixing && play && !focus.held) {
            focus.held=audio.requestAudioFocus(request)==AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
            if (!focus.held) player.command("focusDenied");
        }

        if(play)player.grantOutput();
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
        if(player.service==this) {
            session.setActive(false);
            player.controls.idle();
            PlaybackWidget.show(this,player.state.optString("title","余韵"),"已暂停",false);
            notifications.cancel(ID);
            player.service=null;
            player.releaseIfUnused();
        }
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}

package local.reprise.player;

import android.app.PendingIntent;
import android.content.Intent;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Bundle;
import android.os.Handler;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

final class Controls extends MediaSession.Callback {
    final MediaSession session;
    final PendingIntent open;
    final MediaArtwork artwork;
    JSONArray catalog=new JSONArray();
    private final PlayerHost player;
    Controls(PlayerHost host,Handler handler) {
        player=host;
        artwork=new MediaArtwork(handler,()->{
            if(player.service!=null)player.service.artworkChanged();
        });
        open=PendingIntent.getActivity(host,0,new Intent(host,PlayerActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        session=new MediaSession(host,"Reprise");
        session.setSessionActivity(open);
        session.setCallback(this,handler);
        idle();
    }
    void idle() {
        session.setMetadata(null);
        session.setPlaybackState(new PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY|PlaybackState.ACTION_PLAY_FROM_MEDIA_ID|
              PlaybackState.ACTION_PLAY_FROM_SEARCH|PlaybackState.ACTION_SKIP_TO_PREVIOUS|PlaybackState.ACTION_SKIP_TO_NEXT)
            .setState(PlaybackState.STATE_STOPPED,0,0).build());
    }
    @Override public void onPlay() { player.request("play"); }
    @Override public void onPause() {
        if(player.service!=null)player.service.userPause();
        player.command("pause");
    }
    @Override public void onSkipToPrevious() { player.request("previous"); }
    @Override public void onSkipToNext() { player.request("next"); }
    @Override public void onSeekTo(long pos) {
        long duration=player.state.optLong("duration");
        player.command("seek:"+Math.max(0,duration>0?Math.min(duration,pos):pos));
    }
    @Override public void onStop() {
        player.command("stop");
        if(player.service!=null)player.service.endSession();
    }
    @Override public void onPlayFromMediaId(String id,Bundle extras) {
        if (id==null || id.isEmpty()) return;
        if (id.equals(player.state.optString("mediaId"))) {onPlay();return;}
        for(int i=0;i<catalog.length();i++){
            JSONObject row=catalog.optJSONObject(i);
            if(row!=null && id.equals(row.optString("id"))) {player.request("car:"+id);return;}
        }
    }
    @Override public void onPlayFromSearch(String query,Bundle extras) {
        String needle=query==null?"":query.toLowerCase(Locale.ROOT).trim();
        if(needle.isEmpty()){onPlay();return;}
        for(int i=0;i<catalog.length();i++){
            JSONObject row=catalog.optJSONObject(i);
            if(row!=null && (row.optString("title")+" "+row.optString("artist")).toLowerCase(Locale.ROOT).contains(needle)){
                player.request("car:"+row.optString("id"));return;
            }
        }
    }
}

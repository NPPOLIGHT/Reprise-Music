package local.reprise.player;

import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Bundle;
import android.os.Handler;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

final class Controls extends MediaSession.Callback {
    final MediaSession session;
    JSONArray catalog=new JSONArray();
    private final PlayerHost player;
    Controls(PlayerHost host,Handler handler) {
        player=host;
        session=new MediaSession(host,"Reprise");
        session.setCallback(this,handler);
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
    @Override public void onSeekTo(long pos) { player.command("seek:"+Math.max(0,pos)); }
    @Override public void onStop() {
        player.command("stop");
        if(player.service!=null)player.service.endSession();
    }
    @Override public void onPlayFromMediaId(String id,Bundle extras) {
        if (id==null) return;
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

package local.reprise.player;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;

public final class PlaybackWidget extends AppWidgetProvider {
    private static PendingIntent control(Context c,String action,int code) {
        return PendingIntent.getForegroundService(c,code,
            new Intent(c,PlaybackService.class).setAction(action),
            PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
    }
    static void show(Context c,String title,String artist,boolean playing) {
        AppWidgetManager mgr=AppWidgetManager.getInstance(c);
        ComponentName id=new ComponentName(c,PlaybackWidget.class);
        if(mgr.getAppWidgetIds(id).length==0)return;
        RemoteViews views=new RemoteViews(c.getPackageName(),R.layout.widget);
        views.setTextViewText(R.id.track,title);
        views.setTextViewText(R.id.performer,artist);
        views.setImageViewResource(R.id.play,playing?android.R.drawable.ic_media_pause:android.R.drawable.ic_media_play);
        views.setContentDescription(R.id.play,playing?"暂停":"播放");
        views.setOnClickPendingIntent(R.id.play,control(c,"toggle",12));
        views.setOnClickPendingIntent(R.id.prev,control(c,"previous",11));
        views.setOnClickPendingIntent(R.id.next,control(c,"next",13));
        views.setOnClickPendingIntent(R.id.cover,PendingIntent.getActivity(c,14,
                new Intent(c,PlayerActivity.class),PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE));
        mgr.updateAppWidget(id,views);
    }
    @Override public void onUpdate(Context c,AppWidgetManager manager,int[] ids){
        PlayerHost p=PlayerHost.current();
        if(p==null)show(c,"余韵","点按播放继续收听",false);
        else p.widget();
    }
}

package local.reprise.testclient;

import android.app.Activity;
import android.appwidget.AppWidgetHost;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.ComponentName;
import android.content.Intent;
import android.media.browse.MediaBrowser;
import android.media.browse.MediaBrowser.MediaItem;
import android.media.session.MediaController;
import android.os.Bundle;
import android.util.Log;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.List;

// Integration fixture, compiled only for an isolated emulator. No private
// player APIs: exercise actual media-browser, transport and widget contracts.
public final class Probe extends Activity {
    static final String PACKAGE="local.reprise.player";
    LinearLayout column;
    MediaBrowser browser;
    MediaController controller;
    AppWidgetHost host;
    int widgetId;
    TextView info;
    String sample;
    void button(String text,Runnable run){
        Button b=new Button(this);
        b.setText(text); b.setAllCaps(false);
        b.setOnClickListener(v->run.run());column.addView(b);
    }
    void note(String line){info.append("\n"+line);Log.i("RepriseLab",line);}
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        column=new LinearLayout(this);column.setOrientation(LinearLayout.VERTICAL);
        column.setPadding(40,100,40,45);
        setContentView(column);
        info=new TextView(this);info.setText("Media browser & widget verification");
        column.addView(info);
        button("Subscribe",this::connect);
        button("Play selected media ID",()->{
            if(controller!=null&&sample!=null)controller.getTransportControls().playFromMediaId(sample,null);
        });
        button("Next via controller",()->{if(controller!=null)controller.getTransportControls().skipToNext();});
        button("Pause via controller",()->{if(controller!=null)controller.getTransportControls().pause();});
        button("Bind widget",this::widget);
        host=new AppWidgetHost(this,300);
        host.startListening();
        int prior=getPreferences(0).getInt("widget",0);
        if(prior!=0) {widgetId=prior;attach();}
    }
    void connect(){
        if(browser!=null)browser.disconnect();
        ComponentName name=new ComponentName(PACKAGE,PACKAGE+".CarBrowser");
        browser=new MediaBrowser(this,name,new MediaBrowser.ConnectionCallback(){
            @Override public void onConnected(){
                controller=new MediaController(Probe.this,browser.getSessionToken());
                note("connected");
                for(String id:new String[]{browser.getRoot(),"local","demo","likes"}) {
                    browser.subscribe(id,new MediaBrowser.SubscriptionCallback(){
                        @Override public void onChildrenLoaded(String id,List<MediaItem> children){
                            note(id+": "+children.size());
                            if ("demo".equals(id)&&!children.isEmpty()) sample=children.get(0).getMediaId();
                        }
                        @Override public void onError(String id){note("failed "+id);}
                    });
                }
            }
            @Override public void onConnectionFailed(){note("not connected");}
        },null);
        browser.connect();
    }
    void widget(){
        AppWidgetManager mgr=AppWidgetManager.getInstance(this);
        ComponentName component=new ComponentName(PACKAGE,PACKAGE+".PlaybackWidget");
        widgetId=host.allocateAppWidgetId();
        if(mgr.bindAppWidgetIdIfAllowed(widgetId,component))attach();
        else startActivityForResult(new Intent(AppWidgetManager.ACTION_APPWIDGET_BIND)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID,widgetId)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_PROVIDER,component),42);
    }
    void attach(){
        AppWidgetProviderInfo item=AppWidgetManager.getInstance(this).getAppWidgetInfo(widgetId);
        if(item!=null){
            column.addView(host.createView(this,widgetId,item),new LinearLayout.LayoutParams(-1,205));
            getPreferences(0).edit().putInt("widget",widgetId).apply();note("widget ready");
        }
    }
    @Override protected void onActivityResult(int request,int status,Intent intent) {
        super.onActivityResult(request,status,intent);
        if(request==42&&status==RESULT_OK)attach();
    }
    @Override protected void onDestroy() {
        if(browser!=null)browser.disconnect();
        host.stopListening();
        super.onDestroy();
    }
}
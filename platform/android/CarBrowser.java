package local.reprise.player;

import android.content.pm.PackageManager;
import android.media.MediaDescription;
import android.media.browse.MediaBrowser.MediaItem;
import android.media.session.MediaSessionManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Process;
import android.service.media.MediaBrowserService;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

// Separate browser endpoint. Only trusted media controllers can browse titles.
// The session is shared with the phone, notification, and widget.
public final class CarBrowser extends MediaBrowserService {
    static final String ROOT="reprise";
    private PlayerHost host;
    @Override public void onCreate() {
        super.onCreate();
        host=PlayerHost.shared(this);
        host.browser=this;
        setSessionToken(host.controls.session.getSessionToken());
    }

    @Override public BrowserRoot onGetRoot(String name,int uid,Bundle hints) {
        PackageManager pm=getPackageManager();
        if (uid==Process.myUid() || uid==Process.SYSTEM_UID ||
                pm.checkSignatures(uid,Process.myUid())==PackageManager.SIGNATURE_MATCH)
            return new BrowserRoot(ROOT,null);
        String[] packages=pm.getPackagesForUid(uid);
        if (packages==null || !java.util.Arrays.asList(packages).contains(name))return null;
        boolean trusted=pm.checkSignatures(uid,Process.SYSTEM_UID)==PackageManager.SIGNATURE_MATCH;
        if(Build.VERSION.SDK_INT>=28) {
            MediaSessionManager manager=getSystemService(MediaSessionManager.class);
            trusted |= manager.isTrustedForMediaControl(new MediaSessionManager.RemoteUserInfo(name,-1,uid));
        }
        if ("com.google.android.projection.gearhead".equals(name))
            trusted |= pm.checkSignatures(name,"com.google.android.gms")==PackageManager.SIGNATURE_MATCH;
        return trusted?new BrowserRoot(ROOT,null):null;
    }

    private MediaItem item(String id,String title,String artist,boolean playable) {
        MediaDescription desc=new MediaDescription.Builder().setMediaId(id).setTitle(title)
                .setSubtitle(artist).build();
        return new MediaItem(desc,playable?MediaItem.FLAG_PLAYABLE:MediaItem.FLAG_BROWSABLE);
    }

    @Override public void onLoadChildren(String parent,Result<List<MediaItem>> result) {
        List<MediaItem> rows=new ArrayList<>();
        if(ROOT.equals(parent)) {
            rows.add(item("local","本地音乐","余韵",false));
            rows.add(item("likes","我喜欢的音乐","余韵",false));
            rows.add(item("demo","循环试听集","余韵",false));
        } else {
            String[] args=parent.split("/");
            boolean page=args.length==2 && args[1].matches("[0-9]{1,6}");
            int start=page?Integer.parseInt(args[1]):0;
            JSONArray catalog=host.controls.catalog;
            for(int i=start;i<catalog.length();i++) {
                JSONObject row=catalog.optJSONObject(i);
                if(row==null || !("likes".equals(args[0])?row.optBoolean("liked"):
                        args[0].equals(row.optString("group"))))continue;
                if (rows.size()==90) {
                    rows.add(item(args[0]+"/"+i,"更多歌曲","下一页",false));break;
                }
                rows.add(item(row.optString("id"),row.optString("title"),row.optString("artist"),true));
            }
        }
        result.sendResult(rows);
    }
    void changed(){
        notifyChildrenChanged(ROOT);
        for(String id:new String[]{"local","likes","demo"})notifyChildrenChanged(id);
    }
    @Override public void onDestroy(){
        host.browser=null;
        host.releaseIfUnused();
        super.onDestroy();
    }
}

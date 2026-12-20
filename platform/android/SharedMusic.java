package local.reprise.player;

import android.Manifest;
import android.app.Activity;
import android.content.ContentUris;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.provider.MediaStore;
import android.provider.MediaStore.Audio.Media;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

// A scan exposes metadata, never a readable file handle. Only checked rows
// from that scan can enter MusicFiles. Store local row numbers, not paths.
final class SharedMusic {
    private static final int REQUEST=44,BATCH=200;
    private static final String DENIED="未获音乐读取权限。可重试或在应用设置中允许，也可直接授权整个音乐文件夹。";
    private static final String PERMISSION=Build.VERSION.SDK_INT>=33
            ?Manifest.permission.READ_MEDIA_AUDIO:Manifest.permission.READ_EXTERNAL_STORAGE;
    private final Context app;
    private final MusicFiles files;
    private final Consumer<String> send;
    private final SharedPreferences saved;
    private final Handler main=new Handler(Looper.getMainLooper());
    private final ExecutorService worker=Executors.newSingleThreadExecutor(task->new Thread(()->{
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
        task.run();
    },"MusicScan"));

    private static final class Scan {
        final CancellationSignal stop=new CancellationSignal();
        final Map<String,Long> choices=new HashMap<>();
        boolean ready;
    }
    private Scan current;
    private boolean requesting,denied;

    SharedMusic(Context app,MusicFiles files,Consumer<String> send) {
        this.app=app;
        this.files=files;
        this.send=send;
        saved=app.getSharedPreferences("selected_audio",Context.MODE_PRIVATE);
    }

    private boolean granted(){return app.checkSelfPermission(PERMISSION)==PackageManager.PERMISSION_GRANTED;}

    // Persist per permission, so an OS upgrade can request the new media
    // grant. Never pop the system dialog repeatedly after a refusal.
    boolean shouldOffer(Activity owner) {
        return owner!=null && !owner.isFinishing() && !owner.isDestroyed() &&
                current==null && !requesting && !granted() &&
                !saved.getBoolean(PERMISSION,false) &&
                !owner.shouldShowRequestPermissionRationale(PERMISSION);
    }

    void resume() {
        if(!granted())return;
        if(requesting)onPermission(REQUEST);
        else if(denied) {
            denied=false;
            send.accept("musicGranted");
        }
    }

    void cancel() {
        denied=false;
        if(current!=null)current.stop.cancel();
        current=null;
    }

    void close(){cancel();worker.shutdownNow();}

    void scan(Activity owner) {
        cancel();
        current=new Scan();
        if(granted()){
            requesting=false;
            start(current);
        } else if(owner==null || owner.isFinishing() || owner.isDestroyed()) {
            fail("请在播放器前台重新扫描。");
        } else if(!requesting)try {
            requesting=true;
            owner.requestPermissions(new String[]{PERMISSION},REQUEST);
            saved.edit().putBoolean(PERMISSION,true).apply();
        }catch(RuntimeException e){requesting=false;fail(DENIED);}
    }

    // Activity recreation can interrupt a pending system prompt while
    // the playback service keeps this host and its page alive.
    void detached() {
        if(!requesting)return;
        requesting=false;
        if(current!=null)fail(DENIED);
    }

    void onPermission(int request) {
        if(request!=REQUEST || !requesting)return;
        requesting=false;
        if(current==null)return;
        if(granted())start(current);
        else fail(DENIED);
    }

    private void fail(String reason) {
        cancel();
        denied=DENIED.equals(reason);
        send.accept("scanMusic:{\"reset\":true,\"items\":[],\"done\":true,\"error\":"+JSONObject.quote(reason)+"}");
    }

    private void post(Scan scan,String message) {
        main.post(()->{if(current==scan)send.accept(message);});
    }

    private void start(Scan scan) {
        worker.execute(()->{
            try {
                // Keep the transient map small. Album art, bytes and digests are
                // only requested via the usual indexer after the user confirms.
                class Page {
                    JSONArray items=new JSONArray();
                    boolean first=true;
                    void flush(boolean done) throws Exception {
                        post(scan,"scanMusic:"+new JSONObject().put("items",items)
                                .put("reset",first).put("done",done));
                        first=false;
                        items=new JSONArray();
                    }
                }
                Page page=new Page();
                query(null,scan.stop,(row,c)->{
                    if(scan.choices.put(row.id,row.number)!=null)return;
                    String title=label(c.getString(6));
                    page.items.put(new JSONObject().put("id",row.id).put("filename",row.name)
                            .put("title",title.isEmpty()?row.name.substring(0,row.name.lastIndexOf('.')):title)
                            .put("artist",label(c.getString(7))).put("album",label(c.getString(8)))
                            .put("seconds",Math.max(0,c.getLong(9))/1000.0)
                            .put("source",row.source).put("folder",row.folder.isEmpty()?"根目录":row.folder));
                    if(page.items.length()>=100)page.flush(false);
                });
                scan.ready=true;
                page.flush(true);
            } catch(Exception e) {
                main.post(()->{if(current==scan)fail(e instanceof SecurityException?DENIED:"无法读取系统音乐索引，请稍后重试。");});
            }
        });
    }

    private static String label(String text) {
        if(text==null || text.equals("<unknown>"))return "";
        return text.length()>256?text.substring(0,256):text;
    }

    private static String error(String message){return "importMusic:{\"error\":"+JSONObject.quote(message)+"}";}

    void select(String payload) {
        Scan scan=current;
        if(scan==null || payload.length()>16384){send.accept(error("请重新扫描并勾选歌曲。"));return;}
        worker.execute(()->{
            try {
                if(!scan.ready || scan.stop.isCanceled())throw new IllegalStateException();
                if(!granted())throw new SecurityException();
                JSONArray ids=new JSONArray(payload);
                if(ids.length()==0 || ids.length()>BATCH)throw new IllegalArgumentException();
                Map<String,Long> chosen=new LinkedHashMap<>();
                for(int i=0;i<ids.length();i++) {
                    String id=ids.getString(i);
                    Long row=scan.choices.get(id);
                    if(row==null)throw new IllegalArgumentException();
                    chosen.put(id,row);
                }
                // Revalidate against MediaStore. Deleted or replaced rows must
                // never grant access to a different file reusing an old number.
                Map<String,Row> found=new HashMap<>();
                query(chosen.values(),scan.stop,(row,c)->{if(chosen.containsKey(row.id))found.put(row.id,row);});
                if(found.isEmpty()){post(scan,error("歌曲已移动或不可用，请重新扫描。"));return;}
                SharedPreferences.Editor edit=saved.edit();
                for(Row row:found.values())edit.putLong(row.id,row.number);
                scan.stop.throwIfCanceled();
                if(!edit.commit())throw new IOException();
                JSONArray items=new JSONArray();
                for(String id:chosen.keySet())if(found.containsKey(id))register(items,found.get(id));
                post(scan,"importMusic:"+items);
            } catch(Exception e) {
                post(scan,error(e instanceof SecurityException?DENIED:"无法添加所选歌曲，请重新扫描。"));
            }
        });
    }

    private void register(JSONArray items,Row row) throws Exception {
        String path=row.folder.isEmpty()?row.name:row.folder+"/"+row.name;
        files.register(items,row.id,row.uri,row.name,"",path,row.size,row.modified,null,null,0);
    }

    boolean forget(String id) {
        if(!saved.contains(id))return false;
        saved.edit().remove(id).apply();
        return true;
    }

    // Called on WebView's background /library thread. A revoked permission or
    // disconnected card leaves the saved selection intact without prompting.
    void restore(JSONArray items) {
        if(!granted())return;
        ArrayList<Long> chosen=new ArrayList<>();
        for(Object value:saved.getAll().values())if(value instanceof Long)chosen.add((Long)value);
        for(int i=0;i<chosen.size();i+=BATCH) {
            try {
                query(chosen.subList(i,Math.min(i+BATCH,chosen.size())),null,(row,c)->{
                    if(saved.contains(row.id))register(items,row);
                });
            }catch(SecurityException denied){return;}
            catch(Exception unavailable){ /* preserve offline selections */ }
        }
    }

    private static final Pattern SKIP=Pattern.compile(
            "(?i)(^|/)(?:\\.[^/]*|alarms?|notifications?|ringtones?|recordings?|recorder|"
            +"(?:sound|call|voice)[ _-]?(?:recordings?|recorder)|录音|通话录音|android/(?:data|obb))(/|$)");

    // Legacy DATA may contain an absolute path. Keep only the relative parent
    // for filtering, and never use DATA to open a song.
    static String folder(String path,boolean relative) {
        if(path==null)return "";
        if(!relative) {
            int end=path.lastIndexOf('/');
            if(end<1)return "";
            path=path.substring(0,end);
            int from=path.startsWith("/storage/emulated/")?18:path.startsWith("/storage/")?9:-1;
            if(from<0)path=path.substring(path.lastIndexOf('/')+1);
            else {
                int split=path.indexOf('/',from);
                path=split<0?"":path.substring(split+1);
            }
        }
        int start=0,end=path.length();
        while(start<end && path.charAt(start)=='/')start++;
        while(end>start && path.charAt(end-1)=='/')end--;
        return path.substring(start,end);
    }

    static boolean accepted(String name,String folder,long size) {
        return size>0 && MusicFiles.supported(name) && !name.startsWith(".") && name.indexOf('/')<0
                && name.indexOf('\\')<0 && !SKIP.matcher(folder).find();
    }

    private static final class Row {
        final long number,size,modified;
        final Uri uri;
        final String id,name,folder,source;
        Row(Cursor c,String name,String folder,long size) {
            this.name=name;
            this.folder=folder;
            this.size=size;
            number=c.getLong(0);
            modified=c.getLong(3)*1000;
            String volume=Build.VERSION.SDK_INT>=29?c.getString(10):null;
            boolean named=volume!=null && !volume.isEmpty();
            source=!named?"共享存储":MediaStore.VOLUME_EXTERNAL_PRIMARY.equals(volume)?"本机存储":"外部存储 "+volume;
            uri=ContentUris.withAppendedId(named?Media.getContentUri(volume):Media.EXTERNAL_CONTENT_URI,number);
            id=MusicFiles.id(uri+"\n"+c.getLong(4)+"\n"+name);
        }
    }

    // Older media databases can leave newly introduced flags unset.
    private static String unset(String field) {return "("+field+" IS NULL OR "+field+"=0)";}

    private interface Visit {void accept(Row row,Cursor cursor) throws Exception;}

    private void query(Collection<Long> ids,CancellationSignal stop,Visit visit) throws Exception {
        boolean relative=Build.VERSION.SDK_INT>=29;
        ArrayList<String> columns=new ArrayList<>();
        Collections.addAll(columns,Media._ID,Media.DISPLAY_NAME,Media.SIZE,Media.DATE_MODIFIED,Media.DATE_ADDED,
                relative?Media.RELATIVE_PATH:Media.DATA,Media.TITLE,Media.ARTIST,Media.ALBUM,Media.DURATION);
        if(relative)columns.add(Media.VOLUME_NAME);
        // Downloads can be valid songs even with IS_MUSIC unset. Query the
        // merged external Audio collection rather than walking private folders.
        String where=unset(Media.IS_ALARM)+" AND "+unset(Media.IS_NOTIFICATION)+" AND "+unset(Media.IS_RINGTONE);
        if(relative)where+=" AND "+unset(Media.IS_PENDING);
        if(Build.VERSION.SDK_INT>=30)where+=" AND "+unset(Media.IS_TRASHED);
        if(Build.VERSION.SDK_INT>=31)where+=" AND "+unset(Media.IS_RECORDING);
        String[] args=null;
        if(ids!=null) {
            args=new String[ids.size()];
            int i=0;
            for(long id:ids)args[i++]=Long.toString(id);
            where+=" AND "+Media._ID+" IN ("+String.join(",",Collections.nCopies(args.length,"?"))+")";
        }
        try(Cursor c=app.getContentResolver().query(Media.EXTERNAL_CONTENT_URI,columns.toArray(new String[0]),
                where,args,ids==null?Media.DATE_ADDED+" DESC, "+Media._ID+" DESC":null,stop)) {
            if(c==null)throw new IOException();
            while(c.moveToNext()) {
                if(stop!=null)stop.throwIfCanceled();
                String name=c.getString(1),folder=folder(c.getString(5),relative);
                long size=c.getLong(2);
                if(accepted(name,folder,size))visit.accept(new Row(c,name,folder,size),c);
            }
        }
    }
}

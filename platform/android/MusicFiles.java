package local.reprise.player;

import android.content.ContentResolver;
import android.content.Context;
import android.content.UriPermission;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

// Only picker grants and checked MediaStore rows are registered. WebView's
// background request thread never accepts a filesystem path from the page.
final class MusicFiles {
    private final ContentResolver resolver;
    private final Map<String,Uri> audio=new ConcurrentHashMap<>(), words=new ConcurrentHashMap<>();
    private final Map<String,Uri> covers=new ConcurrentHashMap<>();
    private static final String[] COLUMNS={Document.COLUMN_DOCUMENT_ID,Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE,Document.COLUMN_SIZE,Document.COLUMN_LAST_MODIFIED};
    private static final Pattern AUDIO=Pattern.compile("(?i).+\\.(mp3|flac|wav|ogg|oga|opus|m4a|aac|ncm)");
    final SharedMusic shared;

    MusicFiles(Context app,Consumer<String> send) {
        resolver=app.getContentResolver();
        shared=new SharedMusic(app,this,send);
    }
    static boolean supported(String name) {
        return name!=null && AUDIO.matcher(name).matches();
    }

    private static String hex(byte[] bytes) {
        StringBuilder out=new StringBuilder(64);
        for(byte b:bytes) out.append(Character.forDigit(b>>4&15,16)).append(Character.forDigit(b&15,16));
        return out.toString();
    }
    static String id(Uri uri) {return id(uri.toString());}
    static String id(String identity) {
        try {return hex(MessageDigest.getInstance("SHA-256").digest(identity.getBytes(StandardCharsets.UTF_8)));}
        catch(Exception impossible){throw new AssertionError(impossible);}
    }
    private static String stem(String name) {
        int i=name.lastIndexOf('.');
        return (i>0?name.substring(0,i):name).toLowerCase(Locale.ROOT);
    }
    private void add(JSONArray output,Uri uri,String name,String root,String path,long size,long modified,Uri lrc,Uri cover,long stamp) throws Exception {
        // MP4 is opt-in only. The page checks for music without a video
        // track before hashing it. Never include MP4 in a shared/tree scan.
        if(!supported(name) && !(root.isEmpty() && name!=null && name.toLowerCase(Locale.ROOT).endsWith(".mp4")))return;
        if(size<=0) {
            try(AssetFileDescriptor f=resolver.openAssetFileDescriptor(uri,"r")){
                if(f!=null)size=f.getLength();
            }
        }
        if(size<=0)return;
        register(output,id(uri),uri,name,root,path,size,modified,lrc,cover,stamp);
    }
    void register(JSONArray output,String key,Uri uri,String name,String root,String path,long size,
                  long modified,Uri lrc,Uri cover,long stamp) throws Exception {
        audio.put(key,uri);
        if(lrc==null)words.remove(key);else words.put(key,lrc);
        if(cover==null)covers.remove(key);else covers.put(key,cover);
        output.put(new JSONObject().put("cover",cover==null?null:id(cover)+":"+stamp).put("id",key).put("size",size).put("name",name)
                .put("modified",modified).put("root",root).put("path",path).put("lyrics",lrc!=null));
    }
    void single(JSONArray output,Uri uri) {
        try(Cursor c=resolver.query(uri,COLUMNS,null,null,null)){
            if(c!=null && c.moveToFirst())add(output,uri,c.getString(1),"",c.getString(1),c.getLong(3),c.getLong(4),null,null,0);
        } catch(Exception ignored) { /* provider unavailable */ }
    }
    private void collectTree(JSONArray output,Uri tree) {
        String root=id(tree);
        ArrayDeque<String[]> dirs=new ArrayDeque<>();
        HashSet<String> seen=new HashSet<>();
        dirs.add(new String[]{DocumentsContract.getTreeDocumentId(tree),""});
        while(!dirs.isEmpty()) {
            String[] pair=dirs.remove();
            if(!seen.add(pair[0]))continue;
            Uri list=DocumentsContract.buildChildDocumentsUriUsingTree(tree,pair[0]);
            try(Cursor c=resolver.query(list,COLUMNS,null,null,null)){
                if(c==null)continue;
                Map<String,Uri> text=new HashMap<>(),art=new HashMap<>();
                Map<String,Long> stamps=new HashMap<>();
                while(c.moveToNext()) {
                    String name=c.getString(1);
                    if(name==null)continue;
                    if(Document.MIME_TYPE_DIR.equals(c.getString(2)))dirs.add(new String[]{c.getString(0),pair[1]+name+"/"});
                    else if(name.toLowerCase(Locale.ROOT).endsWith(".lrc"))
                        text.put(stem(name),DocumentsContract.buildDocumentUriUsingTree(tree,c.getString(0)));
                    else if(name.matches("(?i).+\\.(jpg|jpeg|png|webp)") && c.getLong(3)<=8000000){
                        art.put(stem(name),DocumentsContract.buildDocumentUriUsingTree(tree,c.getString(0)));
                        stamps.put(stem(name),c.getLong(4));
                    }
                }
                c.moveToPosition(-1);
                while(c.moveToNext()) {
                    String name=c.getString(1);
                    if(name==null || Document.MIME_TYPE_DIR.equals(c.getString(2)))continue;
                    Uri doc=DocumentsContract.buildDocumentUriUsingTree(tree,c.getString(0));
                    try{add(output,doc,name,root,pair[1]+name,c.getLong(3),c.getLong(4),text.get(stem(name)),
                            art.get(stem(name)),stamps.getOrDefault(stem(name),0L));}
                    catch(Exception ignored){ /* other files remain usable */ }
                }
            } catch(RuntimeException ignored) { /* keep old references offline */ }
        }
    }
    WebResourceResponse library() {
        JSONArray all=new JSONArray();
        shared.restore(all);
        for(UriPermission grant:resolver.getPersistedUriPermissions()) {
            if(!grant.isReadPermission())continue;
            Uri uri=grant.getUri();
            if(DocumentsContract.isTreeUri(uri))collectTree(all,uri);
            else single(all,uri);
        }
        return new WebResourceResponse("application/json","UTF-8",new ByteArrayInputStream(all.toString().getBytes(StandardCharsets.UTF_8)));
    }
    void forget(String key) {
        Uri uri=audio.remove(key);
        words.remove(key);
        covers.remove(key);
        if(shared.forget(key))return;
        if(uri!=null && !DocumentsContract.isTreeUri(uri))try {
            resolver.releasePersistableUriPermission(uri,android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch(SecurityException ignored) { }
    }

    private static byte[] part(InputStream in,long offset,int count) throws IOException {
        for(long left=offset;left>0;) {
            long moved=in.skip(left);
            if(moved<=0) {
                if(in.read()<0)throw new IOException();
                moved=1;
            }
            left-=moved;
        }
        byte[] bytes=new byte[count];
        int done=0;
        while(done<count) {
            int n=in.read(bytes,done,count-done);
            if(n<=0)throw new IOException();
            done+=n;
        }
        return bytes;
    }
    private byte[] read(Uri request) throws Exception {
        if(request.getPathSegments().size()!=2)return null;
        String key=request.getLastPathSegment(),kind=request.getPathSegments().get(0);
        Uri uri="lyric".equals(kind)?words.get(key):"cover".equals(kind)?covers.get(key):audio.get(key);
        if(uri==null)return null;
        try(InputStream in=resolver.openInputStream(uri)){
            if(in==null)return null;
            if("part".equals(kind)) {
                long offset=Long.parseLong(request.getQueryParameter("offset"));
                int count=Integer.parseInt(request.getQueryParameter("count"));
                if(offset<0 || count<1 || count>1048576)return null;
                return part(in,offset,count);
            }
            byte[] buffer=new byte[65536];
            int n;
            if("lyric".equals(kind)||"cover".equals(kind)){
                int limit="cover".equals(kind)?8000000:2097152;
                ByteArrayOutputStream text=new ByteArrayOutputStream();
                while((n=in.read(buffer))>0) {
                    if(text.size()+n>limit)return null;
                    text.write(buffer,0,n);
                }
                return text.toByteArray();
            }
            if("digest".equals(kind)){
                MessageDigest sha=MessageDigest.getInstance("SHA-256");
                while((n=in.read(buffer))>0)sha.update(buffer,0,n);
                return hex(sha.digest()).getBytes(StandardCharsets.US_ASCII);
            }
        }
        return null;
    }
    WebResourceResponse bytes(Uri req) {
        try{
            byte[] b=read(req);
            if(b!=null)return new WebResourceResponse("application/octet-stream",null,200,"OK",
                    java.util.Collections.singletonMap("Cache-Control","no-store"),new ByteArrayInputStream(b));
        }catch(Exception ignored){}
        return new WebResourceResponse("text/plain","UTF-8",404,"Missing",null,null);
    }
}

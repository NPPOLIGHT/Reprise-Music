package local.reprise.player;

import android.app.Activity;
import android.content.Context;
import android.content.MutableContextWrapper;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.content.ClipData;
import android.content.Intent;
import android.content.ActivityNotFoundException;
import android.net.Uri;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import java.io.IOException;
import java.util.ArrayList;
import android.content.ContentResolver;
import android.content.UriPermission;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

// No network or storage permission. The system picker grants read access
// to the specific documents chosen by the listener.
final class PlayerHost extends android.content.ContextWrapper {
    private static final int PICK = 41;
    private static final int SURFACE = 0xff030305;
    private String palette="prism:library";
    private static final String PAGE = "https://appassets.androidplatform.net/reprise.html";
    private WebView web;
    private ValueCallback<Uri[]> pending;

    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private final ExecutorService reader = Executors.newSingleThreadExecutor();
    private final MusicFiles files;
    final Controls controls;
    private final Routes routes;
    CarBrowser browser;
    private boolean prepared;
    private String deferred;
    private boolean textPicker;
    private String saving;
    private static final int FOLDER=42,SAVE=43;

    static PlayerHost current(){return instance;}
    void widget() {
        PlaybackWidget.show(this,state.optString("title","余韵"),state.optString("artist","本地音乐"),state.optBoolean("playing"));
    }
    void request(String action) {
        if(service!=null) { command(action);return; }
        try {
            startForegroundService(new Intent(this,PlaybackService.class).setAction(action));
        }catch(RuntimeException error){command("serviceDenied");}
    }
    private void prompt(String text) {
        if(activity==null)return;
        try {
            if ("folder".equals(text)) {
                Intent pick=new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
                    .putExtra(Intent.EXTRA_LOCAL_ONLY,true);
                activity.startActivityForResult(pick,FOLDER);
            } else if(text.startsWith("save:")){
                JSONObject doc=new JSONObject(text.substring(5));
                String name=doc.getString("name");
                if(name.contains("/") || name.contains("\\") || !name.matches("(?i).+\\.(json|m3u8|csv)"))return;
                String mime=name.endsWith(".json")?"application/json":name.endsWith(".csv")?"text/csv":"audio/x-mpegurl";
                saving=doc.getString("text");
                Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT).setType(mime)
                    .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_TITLE,name)
                    .putExtra(Intent.EXTRA_LOCAL_ONLY,true);
                activity.startActivityForResult(intent,SAVE);
            }
        } catch(Exception error){saving=null;command("notice:无法打开系统文件选择器。");}
    }
    private boolean documentResult(int request,int status,Intent result) {
        if(request!=FOLDER && request!=SAVE)return false;
        Uri uri=status==Activity.RESULT_OK && result!=null?result.getData():null;
        String text=saving;
        if(request==SAVE)saving=null;
        if(uri==null||!"content".equals(uri.getScheme()))return true;
        if(request==FOLDER) {
            try {
                getContentResolver().takePersistableUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION);
                command("folderReady");
            }catch(SecurityException denied){command("notice:未能保留文件夹读取权限。");}
        } else if(text!=null) {
            reader.execute(()->{
                try(java.io.OutputStream out=getContentResolver().openOutputStream(uri,"wt")){
                    if(out==null)throw new IOException();
                    out.write(text.getBytes(StandardCharsets.UTF_8));
                    out.flush();
                    handler.post(()->command("notice:导出完成。"));
                }catch(Exception error){handler.post(()->command("notice:无法写入所选位置。"));}
            });
        }
        return true;
    }

    private boolean handle(String text) {
        if (text.startsWith("window:palette:")) {
            String next=text.substring("window:palette:".length());
            if(next.length()<32 && next.matches("(prism|classic|night|lines|paper):(library|detail)")){
                palette=next;
                if(activity!=null)activity.palette(palette);
            }
            return true;
        }
        if (text.startsWith("save:") || "folder".equals(text)){prompt(text);return true;}
        if (text.startsWith("catalog:")){
            try {
                controls.catalog=new JSONArray(text.substring(8));
                if(browser!=null)browser.changed();
            } catch(Exception ignored) {}
            return true;
        }
        if (text.startsWith("forget:")){files.forget(text.substring(7));return true;}
        if ("output".equals(text)){routes.choose(activity);return true;}
        if ("ready".equals(text)) {
            prepared=true;
            routes.reconnect();
            if(deferred!=null){
                String action=deferred;
                deferred=null;
                command(action);
            }
            return true;
        }
        return false;
    }

    private void register(ArrayList<Uri> files) {
        reader.execute(() -> {
            JSONArray items = new JSONArray();
            boolean temporary = false;
            for (Uri uri : files) {
                try {
                    int before=items.length();
                    this.files.single(items,uri);
                    if(items.length()==before)continue;
                    getContentResolver().takePersistableUriPermission(uri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } catch (SecurityException denied) { temporary = true; }
            }
            boolean warn = temporary;
            handler.post(() -> {
                if (web == null) return;
                if (items.length() == 0) {
                    Toast.makeText(this,"无法读取，请选择本机的音频文件",Toast.LENGTH_SHORT).show();
                    return;
                }
                if (warn) Toast.makeText(this,"部分文件只在本次打开时可用",Toast.LENGTH_SHORT).show();
                String data = JSONObject.quote(items.toString());
                web.evaluateJavascript("window.dispatchEvent(new CustomEvent('reprise-files',"
                        + "{detail:JSON.parse("+data+")}))",null);
            });
        });
    }

    private final Handler handler = new Handler(Looper.getMainLooper());
    private static PlayerHost instance;
    private final MutableContextWrapper context;
    private PlayerActivity activity;
    private WebMessagePort channel;
    private boolean starting;
    PlaybackService service;
    JSONObject state = new JSONObject();

    static PlayerHost shared(Context app) {
        if (instance == null) instance = new PlayerHost(app.getApplicationContext());
        return instance;
    }

    void attach(PlayerActivity owner, FrameLayout root) {
        activity = owner;
        routes.schedule();
        context.setBaseContext(owner);
        if (web.getParent()!=null) ((FrameLayout)web.getParent()).removeView(web);
        root.addView(web);
        owner.palette(palette);
    }

    void detach(PlayerActivity owner) {
        if (owner != activity) return;
        if (web.getParent()!=null) ((FrameLayout)web.getParent()).removeView(web);
        context.setBaseContext(getBaseContext());
        activity=null;
        if (pending!=null) pending.onReceiveValue(null);
        pending=null;
        releaseIfUnused();
    }

    void releaseIfUnused() {
        if (activity!=null || service!=null || browser!=null || starting || web==null) return;
        if (channel!=null) channel.close();
        channel=null;
        routes.release();
        controls.session.release();
        reader.shutdownNow();
        web.destroy();
        web=null;
        if (instance==this) instance=null;
    }

    void serviceAttached(PlaybackService owner) {
        starting=false;
        service=owner;
    }

    void command(String action) {
        if (channel!=null && prepared) channel.postMessage(new WebMessage(action));
        else if ("play".equals(action)||"pause".equals(action)||"next".equals(action)||"previous".equals(action)
             ||"stop".equals(action)||action.startsWith("car:")) deferred=action;
    }

    // Only the single trusted, packaged main document gets a port. There
    // is no global JavaScript interface and the page has no network access.
    private void connect() {
        prepared=false;
        if (channel!=null) channel.close();
        WebMessagePort[] ports=web.createWebMessageChannel();
        channel=ports[0];
        channel.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override public void onMessage(WebMessagePort port, WebMessage message) {
                if (port!=channel || web==null || !PAGE.equals(web.getUrl())) return;
                String text=message.getData();
                if (text==null || text.length()>16*1024*1024) return;
                if (handle(text) || text.length()>8192) return;
                if ("settings".equals(text) && activity!=null) {
                    try {
                        Intent details = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.fromParts("package",getPackageName(),null));
                        activity.startActivity(details);
                    } catch (ActivityNotFoundException ignored) { }
                    return;
                }
                if ("quit".equals(text)) {
                    if (service!=null) service.endSession();
                    if (activity!=null) activity.finishAndRemoveTask();
                    return;
                }
                if ("stopped".equals(text)) {
                    if (service!=null) service.endSession();
                    return;
                }
                try { state=new JSONObject(text); }
                catch (Exception invalid) { return; }
                if (service!=null) service.sync();
                else if (state.optBoolean("playing") && !starting) {
                    starting=true;
                    try {
                        startForegroundService(new Intent(PlayerHost.this,PlaybackService.class));
                    } catch (RuntimeException rejected) {
                        starting=false;
                        command("serviceDenied");
                    }
                }
            }
        });
        web.postWebMessage(new WebMessage("reprise-audio",new WebMessagePort[]{ports[1]}),Uri.parse(ORIGIN));
    }

    void updateRoute(){routes.refresh();}
    void back() {
        if (web==null) return;
        web.evaluateJavascript("window.repriseBack?.()",result -> {
            if (!"true".equals(result) && activity!=null) activity.moveTaskToBack(true);
        });
    }

    private PlayerHost(Context app) {
        super(app);
        files=new MusicFiles(getContentResolver());
        controls=new Controls(this,handler);
        routes=new Routes(this,handler);
        context = new MutableContextWrapper(app);
        web = new WebView(context);
        web.setBackgroundColor(SURFACE);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView view, String url) {
                if (PAGE.equals(url)) connect();
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri url = req.getUrl();
                if (req.isForMainFrame() && "reprise".equals(url.getScheme())
                        && "forget".equals(url.getHost()) && url.getLastPathSegment() != null)
                    files.forget(url.getLastPathSegment());
                return !PAGE.equals(url.toString());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                if (PAGE.equals(req.getUrl().toString()) && req.isForMainFrame()) {
                    try {
                        return new WebResourceResponse("text/html","UTF-8",getAssets().open("Reprise.html"));
                    } catch (IOException ignored) { }
                }
                String address = req.getUrl().toString();
                if ("GET".equals(req.getMethod())) {
                    if (address.equals(ORIGIN+"/library")) return files.library();
                    if (address.startsWith(ORIGIN+"/")) return files.bytes(req.getUrl());
                }
                String scheme = req.getUrl().getScheme();
                if ("https".equals(scheme) || "http".equals(scheme))
                    return new WebResourceResponse("text/plain","UTF-8",null);
                return null;
            }
        });
        web.setWebChromeClient(new WebChromeClient(){
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> done,
                                                        FileChooserParams params) {
                if (pending != null) pending.onReceiveValue(null);
                pending = done;
                textPicker=params.getMode()==FileChooserParams.MODE_OPEN;
                Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        // Providers often classify .ncm as generic binary data.
                        // MusicFiles checks extensions before persisting any grant.
                        .setType("*/*")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
                        .putExtra(Intent.EXTRA_LOCAL_ONLY, true)
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, !textPicker);
                try {
                    if (activity==null) throw new ActivityNotFoundException();
                    activity.startActivityForResult(pick,PICK);
                } catch (ActivityNotFoundException noPicker) {
                    done.onReceiveValue(null);
                    pending = null;
                    Toast.makeText(PlayerHost.this,"未找到文件选择器",Toast.LENGTH_SHORT).show();
                }
                return true;
            }
        });
        web.loadUrl(PAGE);
    }

    void onResult(int request, int status, Intent result) {
        if (documentResult(request,status,result)) return;
        if (request != PICK || pending == null) return;
        ArrayList<Uri> files = new ArrayList<>();
        if (status == Activity.RESULT_OK && result != null) {
            ClipData many = result.getClipData();
            if (many != null) {
                for (int i=0; i<many.getItemCount(); i++) add(files,many.getItemAt(i).getUri());
            } else add(files,result.getData());
        }
        pending.onReceiveValue(textPicker && !files.isEmpty()?new Uri[]{files.get(0)}:null);
        if (!textPicker && !files.isEmpty()) register(files);
        pending = null;
    }

    private void add(ArrayList<Uri> files, Uri uri) {
        if (uri != null && "content".equals(uri.getScheme()) && !files.contains(uri))
            files.add(uri);
    }

}

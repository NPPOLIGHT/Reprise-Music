package local.reprise.player;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Handler;
import android.os.Process;
import android.util.Base64;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

// One current track, one pending thumbnail. Never open files or fetch URIs
// supplied by the page. The session may keep a published bitmap after a skip.
final class MediaArtwork {
    private static final int BYTES=128*1024,BASE64_LENGTH=4*((BYTES+2)/3),SIDE=320;
    private final Handler main;
    private final Runnable changed;
    private final ThreadPoolExecutor decoder=new ThreadPoolExecutor(1,1,15,TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(1),task->new Thread(()->{
                Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
                task.run();
            },"MediaArtwork"),new ThreadPoolExecutor.DiscardOldestPolicy());
    private volatile long generation;
    private String id="";
    private Bitmap image;

    MediaArtwork(Handler main,Runnable changed) {
        this.main=main;
        this.changed=changed;
        decoder.allowCoreThreadTimeOut(true);
    }

    Bitmap image(){return image;}

    // The host calls select before publishing the new text metadata, even
    // when successive songs have identical titles, artists and durations.
    void select(String token) {
        if(id.equals(token))return;
        id=token.length()<64 && token.matches("[ -~]+")?token:"";
        generation++;
        decoder.getQueue().clear();
        image=null;
    }

    void receive(String message) {
        if(id.isEmpty() || message.length()>BASE64_LENGTH+512)return;
        final String jpeg;
        try {
            JSONObject data=new JSONObject(message.substring(4));
            if(!id.equals(data.opt("mediaId")) || !(data.opt("jpeg") instanceof String))return;
            jpeg=data.getString("jpeg");
        }catch(Exception invalid){return;}
        if(jpeg.length()>BASE64_LENGTH)return;
        long token=++generation;
        if(jpeg.isEmpty()) {
            decoder.getQueue().clear();
            if(image!=null){image=null;changed.run();}
            return;
        }
        decoder.execute(()->{
            if(generation!=token)return;
            Bitmap result=decode(jpeg);
            if(result==null)return;
            main.post(()->{
                if(generation!=token){result.recycle();return;}
                image=result;
                changed.run();
            });
        });
    }

    private static Bitmap decode(String jpeg) {
        try {
            byte[] raw=Base64.decode(jpeg,Base64.NO_WRAP);
            if(raw.length>BYTES || raw.length<4 || raw[0]!=(byte)0xff || raw[1]!=(byte)0xd8)return null;
            BitmapFactory.Options bounds=new BitmapFactory.Options();
            bounds.inJustDecodeBounds=true;
            BitmapFactory.decodeByteArray(raw,0,raw.length,bounds);
            if(!"image/jpeg".equals(bounds.outMimeType) || bounds.outWidth<1 || bounds.outWidth>SIDE ||
                    bounds.outHeight<1 || bounds.outHeight>SIDE)return null;
            return BitmapFactory.decodeByteArray(raw,0,raw.length);
        }catch(RuntimeException | OutOfMemoryError invalid){return null;}
    }

    void close() {
        generation++;
        id="";
        image=null;
        decoder.shutdownNow();
    }
}

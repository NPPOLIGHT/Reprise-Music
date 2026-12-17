package local.reprise.player;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;
import android.media.AudioManager;

public final class PlayerActivity extends Activity {
    private PlayerHost player;
    private static final int SURFACE = 0xff0b1020;
    @Override public void onBackPressed() { player.back(); }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().setStatusBarColor(SURFACE);
        getWindow().setNavigationBarColor(SURFACE);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(SURFACE);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, event) -> {
                Insets i = event.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        player=PlayerHost.shared(this);
        player.attach(this,root);
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 33)
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT,player::back);
    }
    @Override protected void onResume() {
        super.onResume();
        if(player!=null) player.updateRoute();
    }
    @Override protected void onActivityResult(int request, int status, Intent result) {
        super.onActivityResult(request,status,result);
        player.onResult(request,status,result);
    }
    @Override protected void onDestroy() {
        if (player!=null) player.detach(this);
        super.onDestroy();
    }
}

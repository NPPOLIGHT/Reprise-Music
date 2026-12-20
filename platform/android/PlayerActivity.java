package local.reprise.player;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.graphics.Insets;
import android.graphics.drawable.GradientDrawable;
import android.graphics.Color;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;
import android.media.AudioManager;

public final class PlayerActivity extends Activity {
    private PlayerHost player;
    private FrameLayout root;
    private boolean sideNavigation;
    private String currentPalette="prism:library";

    // A moving cover can otherwise keep the compositor at 120 Hz even
    // when the only new spectrum samples arrive at 30 Hz. Vote for a
    // seamless 60 Hz mode on this window, never change system settings.
    private boolean touching;
    private final Runnable settle = () -> {
        if (Build.VERSION.SDK_INT < 31 || touching || root == null ||
                !root.hasWindowFocus() || isInMultiWindowMode() || isFinishing()) return;
        android.view.Display display = root.getDisplay();
        if (display == null) return;
        android.view.Display.Mode mode = display.getMode();
        if (mode.getRefreshRate() <= 61f) return;
        for (float hz : mode.getAlternativeRefreshRates()) {
            if (Math.abs(hz - 60f) < 1f) {
                preferRate(hz);
                return;
            }
        }
    };

    private void preferRate(float hz) {
        Window w = getWindow();
        android.view.WindowManager.LayoutParams lp = w.getAttributes();
        if (lp.preferredRefreshRate == hz) return;
        lp.preferredRefreshRate = hz;
        w.setAttributes(lp);
    }
    private void interaction(boolean release) {
        if (root == null || Build.VERSION.SDK_INT < 31) return;
        root.removeCallbacks(settle);
        preferRate(0f);
        if (release && !touching) root.postDelayed(settle, 2600);
    }
    @Override public boolean dispatchTouchEvent(android.view.MotionEvent event) {
        int action = event.getActionMasked();
        if (action == android.view.MotionEvent.ACTION_DOWN) {
            touching = true;
            interaction(false);
        } else if (action == android.view.MotionEvent.ACTION_UP ||
                   action == android.view.MotionEvent.ACTION_CANCEL) {
            touching = false;
            interaction(true);
        }
        return super.dispatchTouchEvent(event);
    }

    // The platform may ignore rotation in split-screen, desktop mode and on
    // large displays. The same editor remains usable at the available size.
    void precisionOrientation(boolean active, int restore) {
        if (isFinishing() || isDestroyed()) return;
        if (active && (isInMultiWindowMode() ||
                getResources().getConfiguration().smallestScreenWidthDp >= 600)) return;
        int next = active ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE : restore;
        try {
            if (getRequestedOrientation() != next) setRequestedOrientation(next);
        } catch (IllegalStateException | SecurityException ignored) {
            // Some vendors restrict orientation changes outside fullscreen.
        }
    }

    // Insets belong to the screen, not the music content. Match their two
    // surfaces independently: the paper theme has a dark green transport bar.
    void palette(String appearance) {
        if(root==null)return;
        currentPalette=appearance;
        String name=appearance.split(":",2)[0];
        boolean detail=appearance.endsWith(":detail");
        int top=0xff030305,bottom=detail?0xff050507:0xff0b0b0d;
        switch(name){
            case "classic":
                top=detail?0xff14283f:0xffeef2f8;
                bottom=detail?0xff101929:0xffffffff;break;
            case "night":
                top=0xff0a1622;bottom=0xff0b151f;break;
            case "lines":
                top=bottom=0xfffdfdfb;break;
            case "paper":
                top=0xfff7f1e2;bottom=detail?0xfff5efdf:0xff243831;break;
        }
        if(sideNavigation)bottom=top;
        root.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,new int[]{top,bottom}));
        Window w=getWindow();
        if(Build.VERSION.SDK_INT>=29){
            w.setStatusBarContrastEnforced(false);
            w.setNavigationBarContrastEnforced(false);
        }
        if(Build.VERSION.SDK_INT>=30){
            if(Build.VERSION.SDK_INT<35){
                w.setStatusBarColor(Color.TRANSPARENT);
                w.setNavigationBarColor(Color.TRANSPARENT);
            }
            int status=WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS;
            int nav=WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            WindowInsetsController controller=w.getInsetsController();
            if(controller!=null)controller.setSystemBarsAppearance(
                (Color.luminance(top)>.5?status:0)|(Color.luminance(bottom)>.5?nav:0),status|nav);
        }else{
            w.setStatusBarColor(top);
            w.setNavigationBarColor(bottom);
            View decor=w.getDecorView();
            int status=View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR,nav=View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            decor.setSystemUiVisibility((decor.getSystemUiVisibility()&~(status|nav))|
                (Color.luminance(top)>.5?status:0)|(Color.luminance(bottom)>.5?nav:0));
        }
    }
    @Override public void onBackPressed() { player.back(); }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        root=new FrameLayout(this);
        root.setBackgroundColor(0xff030305);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, event) -> {
                Insets i = event.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                Insets nav=event.getInsets(WindowInsets.Type.navigationBars());
                boolean side=nav.left>0 || nav.right>0;
                if(side!=sideNavigation){sideNavigation=side;palette(currentPalette);}
                view.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        player=PlayerHost.shared(this);
        setContentView(root);
        player.attach(this,root);
        if (Build.VERSION.SDK_INT >= 33)
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT,player::back);
    }
    @Override protected void onResume() {
        super.onResume();
        if(player!=null) player.resumed(this);
    }
    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (!focused) touching = false;
        interaction(focused);
        if (focused && player!=null) player.focused(this);
    }
    @Override protected void onPause() {
        touching = false;
        interaction(false);
        if(player!=null)player.paused(this);
        super.onPause();
    }
    @Override public void onRequestPermissionsResult(int request,String[] permissions,int[] results) {
        super.onRequestPermissionsResult(request,permissions,results);
        if(player!=null) player.onPermission(request);
    }
    @Override protected void onActivityResult(int request, int status, Intent result) {
        super.onActivityResult(request,status,result);
        player.onResult(request,status,result);
    }
    @Override protected void onDestroy() {
        if (root != null) root.removeCallbacks(settle);
        if (player!=null) player.detach(this);
        super.onDestroy();
    }
}

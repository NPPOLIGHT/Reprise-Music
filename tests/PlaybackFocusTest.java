package local.reprise.player;

// Standalone JVM regression test. No device, Android SDK or audio needed.
public final class PlaybackFocusTest {
    private static void check(boolean condition,String event) {
        if (!condition) throw new AssertionError(event);
    }
    private static PlaybackFocus playing() {
        PlaybackFocus f=new PlaybackFocus();
        f.held=true;
        check(!f.shouldRelease(true,false),"normal playback");
        return f;
    }
    public static void main(String[] args) {
        PlaybackFocus f=playing();
        f.interrupt(true);
        check(!f.shouldRelease(false,false),"pause after transient loss");
        f.interrupt(false);
        check("play".equals(f.gain(42,41)),"second interruption preserved resume");
        check(f.gain(42,41)==null,"no duplicate play");
        check(!f.shouldRelease(true,false) && !f.waiting(),"play acknowledgement");
        check(f.shouldRelease(false,false),"regular pause");

        f=playing();
        f.interrupt(true);
        check("play".equals(f.gain(0,500)),"gain before pause acknowledgement");
        check(!f.shouldRelease(false,false),"late pause did not release focus");
        check(!f.shouldRelease(true,false) && !f.waiting(),"resumed");

        f=playing();
        f.interrupt(true);
        f.cancelResume();
        check(f.shouldRelease(false,false) && f.gain(0,10)==null,"headphones or explicit pause");
        f=playing();
        f.interrupt(true);
        check(f.shouldRelease(false,true) && f.release(),"mixing abandons focus");
        check(f.gain(0,10)==null && !f.release(),"ignore stale callback");
        f=playing();
        f.interrupt(true);
        check(f.release() && f.gain(0,10)==null,"permanent loss after transient loss");
        f=playing();
        f.interrupt(true);
        check("deadline".equals(f.gain(42,42)) && !f.waiting(),"timer wins on focus gain");
        f=playing();
        f.interrupt(true);
        check(!f.shouldRelease(false,false) && f.shouldRelease(true,false),"manual play needs fresh focus");
        System.out.println("PlaybackFocus PASS");
    }
}

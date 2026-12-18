package local.reprise.player;

// Single main looper. Focus loss, WebView pause acknowledgement and gain
// are asynchronous. Preserve the interruption through a late pause reply.
final class PlaybackFocus {
    boolean held;
    private boolean interrupted, resuming, wasPlaying;
    void interrupt(boolean playing) {
        interrupted=held && (playing || waiting());
        resuming=false;
    }
    boolean waiting() { return interrupted || resuming; }
    String gain(long deadline,long now) {
        if (!held || !interrupted) return null;
        interrupted=false;
        if (deadline>0 && deadline<=now) return "deadline";
        resuming=true;
        return "play";
    }
    boolean shouldRelease(boolean playing,boolean mixing) {
        // Explicit play while still interrupted must acquire fresh focus.
        boolean restart=playing && !wasPlaying && interrupted;
        wasPlaying=playing;
        if (playing) resuming=false;
        return mixing || restart || (!playing && !waiting());
    }
    void cancelResume() { interrupted=false; resuming=false; }
    boolean release() {
        boolean abandon=held;
        held=false;
        cancelResume();
        return abandon;
    }
}

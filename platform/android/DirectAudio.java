package local.reprise.player;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayDeque;
import java.util.Base64;
import java.util.concurrent.locks.LockSupport;

// Only the packaged page's message port can supply PCM. The page owns all DSP.
// One writer owns the AudioTrack through release, including during rapid seeks.
final class DirectAudio {
    interface Sender { void send(String message); }
    private static final int FRAME = 8; // two little-endian float32 samples
    private static final int MAX_DATA = 12288 * FRAME / 3 * 4;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Sender sender;
    private final Thread writer = new Thread(this::run, "Reprise PCM");
    private volatile Stream active;
    private volatile boolean closed;
    private long lastId;

    DirectAudio(Sender sender) { this.sender = sender; }

    // Main thread. Never wait for the audio driver or decode here.
    boolean receive(String text) {
        if (text == null || !text.startsWith("pcm:")) return false;
        if (closed) return true;
        int sep = text.indexOf(':', 4);
        if (sep < 5 || sep > 9) return true;
        int arg = text.indexOf(':', sep + 1);
        int end = arg < 0 ? text.length() : arg;
        if (end - sep > 20) return true;
        long id;
        try { id = Long.parseLong(text.substring(sep + 1, end)); }
        catch (NumberFormatException invalid) { return true; }
        if (id <= 0) return true;

        String op = text.substring(4, sep);
        Stream s = active;
        if ("open".equals(op)) {
            if (id <= lastId) return true;
            lastId = id;
            try {
                if (arg < 0 || text.length() > 100) throw new IllegalArgumentException();
                int split = text.indexOf(':', arg + 1);
                if (split < 0) throw new IllegalArgumentException();
                int rate = Integer.parseInt(text.substring(arg + 1, split));
                if (rate < 8000 || rate > 192000) throw new IllegalArgumentException();
                active = new Stream(id, rate, volume(text.substring(split + 1)));
                if (writer.getState() == Thread.State.NEW) writer.start();
            } catch (IllegalArgumentException invalid) {
                active = null;
                sender.send("pcm:error:" + id + ":0");
            }
        } else if (s == null || s.id != id) {
            return true;
        } else if ("stop".equals(op)) {
            active = null;
        } else if ("end".equals(op)) {
            s.ended = true;
        } else if ("data".equals(op)) {
            int size = text.length() - arg - 1;
            if (arg < 0 || size <= 0 || size > MAX_DATA || s.ended ||
                    !s.offer(text.substring(arg + 1))) s.invalid = true;
        } else if ("gain".equals(op)) {
            try {
                if (arg < 0 || text.length() > 80) throw new IllegalArgumentException();
                s.volume = volume(text.substring(arg + 1));
            } catch (IllegalArgumentException invalid) { s.invalid = true; }
        } else return true;
        LockSupport.unpark(writer);
        return true;
    }

    private static float volume(String value) {
        float v = Float.parseFloat(value);
        if (!(v >= 0 && v <= 1)) throw new IllegalArgumentException();
        return v;
    }

    void reset() {
        active = null;
        lastId = 0;
        LockSupport.unpark(writer);
    }

    void close() {
        closed = true;
        reset();
    }

    private void run() {
        Stream current = null;
        for (;;) {
            Stream next = active;
            if (current != next) {
                if (current != null) current.release(false);
                current = next;
            }
            if (closed) {
                if (current != null) current.release(false);
                return;
            }
            if (current == null || current.finished) {
                LockSupport.park();
                continue;
            }
            try {
                if (current.track == null) current.open();
                if (current == active) {
                    int delay = current.pump();
                    if (delay > 0) LockSupport.parkNanos(delay * 1000000L);
                }
            } catch (RuntimeException failed) {
                current.finish(false);
            }
        }
    }

    private final class Stream {
        final long id;
        final int rate;
        final ArrayDeque<String> packets = new ArrayDeque<>();
        int chars;
        volatile boolean ended, invalid;
        volatile float volume;

        // Everything below belongs to the writer thread.
        AudioTrack track;
        ByteBuffer packet, silence;
        float applied = -1;
        boolean started, finished;
        long written, rendered, padding, nextReport, progressAt;

        Stream(long id, int rate, float volume) {
            this.id = id;
            this.rate = rate;
            this.volume = volume;
        }

        // Bound the encoded queue independently of the page's 1.8 s window.
        synchronized boolean offer(String data) {
            if (packets.size() >= 128 || chars + data.length() > rate * 24 + MAX_DATA) return false;
            chars += data.length();
            packets.addLast(data);
            return true;
        }

        synchronized String poll() {
            String data = packets.pollFirst();
            if (data != null) chars -= data.length();
            return data;
        }

        void report(String message) {
            main.post(() -> {
                if (active != this || closed) return;
                if (message.startsWith("pcm:error:") || message.startsWith("pcm:done:")) {
                    active = null;
                    LockSupport.unpark(writer);
                }
                sender.send(message);
            });
        }

        void open() {
            int min = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_STEREO,
                    AudioFormat.ENCODING_PCM_FLOAT);
            if (min <= 0 || min > FRAME * rate * 2) throw new IllegalStateException();
            int frames = Math.max(rate / 5, (min + FRAME - 1) / FRAME);
            track = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
                .setAudioFormat(new AudioFormat.Builder().setSampleRate(rate)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
                    .setEncoding(AudioFormat.ENCODING_PCM_FLOAT).build())
                .setTransferMode(AudioTrack.MODE_STREAM)
                .setBufferSizeInBytes(frames * FRAME).build();
            if (track.getState() != AudioTrack.STATE_INITIALIZED) throw new IllegalStateException();
            applyVolume();
            nextReport = SystemClock.elapsedRealtime() + 100;
            report("pcm:ready:" + id);
        }

        void applyVolume() {
            float target = volume;
            if (applied == target) return;
            if (track.setVolume(target) != AudioTrack.SUCCESS) throw new IllegalStateException();
            applied = target;
        }

        int write(ByteBuffer data) {
            int n = track.write(data, data.remaining(), AudioTrack.WRITE_NON_BLOCKING);
            if (n < 0 || n % FRAME != 0) throw new IllegalStateException();
            return n / FRAME;
        }

        int pump() {
            if (invalid) throw new IllegalStateException();
            applyVolume();
            boolean draining = false;
            while (active == this) {
                if (packet == null) {
                    // Read the end flag before polling, so the last packet cannot
                    // race an end marker and get mistaken for an empty stream.
                    boolean last = ended;
                    String encoded = poll();
                    if (encoded == null) { draining = last; break; }
                    byte[] data = Base64.getDecoder().decode(encoded);
                    if (data.length == 0 || data.length % FRAME != 0) throw new IllegalArgumentException();
                    packet = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
                }
                written += write(packet);
                if (packet.hasRemaining()) break;
                packet = null;
            }
            if (active != this) return 0;
            // A short final clip (or a tail arriving after an underrun) can be
            // smaller than Android's start threshold. Fill at most one buffer
            // with silence, never including that padding in the source clock.
            if (draining && written > 0 && padding < track.getBufferSizeInFrames()) {
                if (silence == null) silence = ByteBuffer.allocate(2048 * FRAME);
                int left = track.getBufferSizeInFrames() - (int) padding;
                while (left > 0 && active == this) {
                    silence.clear();
                    silence.limit(Math.min(left * FRAME, silence.capacity()));
                    int n = write(silence);
                    padding += n;
                    left -= n;
                    if (silence.hasRemaining()) break;
                }
            }
            long now = SystemClock.elapsedRealtime();
            if (!started && written > 0 && active == this) {
                track.play();
                started = true;
                progressAt = now;
            }
            long before = rendered;
            readHead();
            if (draining && rendered >= written) {
                finish(true);
                return 0;
            }
            if (now >= nextReport) {
                report("pcm:head:" + id + ":" + rendered);
                nextReport = now + 100;
            }
            if (rendered > before || rendered == written) progressAt = now;
            if (started && now - progressAt > 4000) throw new IllegalStateException();
            return (int) Math.min(nextReport - now, draining ? 10 : packet != null ? 35 : 100);
        }

        void readHead() {
            if (!started) return;
            // Unsigned modulo delta extends the driver's 32-bit counter. Reject
            // transient resets on route changes instead of jumping to the end.
            long delta = (track.getPlaybackHeadPosition() - rendered) & 0xffffffffL;
            if (delta <= written + padding - rendered) rendered = Math.min(written, rendered + delta);
        }

        void finish(boolean done) {
            finished = true;
            if (!done) {
                try { readHead(); } catch (RuntimeException ignored) {}
            }
            release(done);
            report((done ? "pcm:done:" : "pcm:error:") + id + ":" + rendered);
        }

        void release(boolean drained) {
            if (track == null) return;
            try {
                if (drained) track.stop();
                else {
                    track.pause();
                    track.flush();
                }
            } catch (RuntimeException ignored) {}
            try { track.release(); } catch (RuntimeException ignored) {}
            track = null;
        }
    }
}

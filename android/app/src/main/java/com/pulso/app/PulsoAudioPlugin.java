// Plugin nativo para la música en segundo plano (Android).
// Dos piezas:
// 1) Reproductor NATIVO (ExoPlayer): el audio sale del WebView para
//    que no se corte al salir de la app ni al apagar la pantalla. El
//    <audio> de la WebView se quedaba sin datos en segundo plano.
//    ExoPlayer baja y decodifica en el proceso de la app, con el
//    servicio en primer plano, así que sigue sonando fuera de la app
//    y con la pantalla apagada. Solo música local del teléfono
//    (content://, file://): no hay streams remotos.
//    playUrl(url, title, artist) es idempotente con la misma URL: si
//    esa canción ya suena, no la reinicia; si está en pausa, reanuda.
//    La cola y el orden los sigue llevando la web (MusicPlayer): el
//    plugin solo reproduce URLs y avisa con el evento "playerEvent"
//    cuando la canción termina (ended) o falla (error), para que la
//    web avance la cola.
// 2) Sesión de medios (MediaSessionCompat) + servicio en primer
//    plano AudioForegroundService (notificación MediaStyle con
//    anterior / play-pausa / siguiente). Los botones llegan a la web
//    como evento "mediaControl" (play/pause/next/previous). Sin
//    sesión nativa, la pantalla de bloqueo no muestra controles: el
//    MediaSession de la WebView no genera notificación del sistema
//    (reporte de Luis, build 37). Los botones de auriculares /
//    Bluetooth (onPlay/onPause del callback) mueven el reproductor
//    directo y además avisan a la web para que su estado no se
//    desfase.
// - Uso (ver src/lib/audioService.ts): la web llama a playUrl al
//   sonar (solo local) y a pausePlayer al pausar; el servicio se
//   arranca/para con el reproductor. Nunca se arranca sin música.
// - Registro: MainActivity llama registerPlugin(PulsoAudioPlugin.class)
//   antes de super.onCreate; `cap sync` NO lo registra solo, igual
//   que DeviceMusicPlugin y StepCounterPlugin.
// - Sin dependencias más allá de Android + Capacitor + androidx.media
//   (sesión) + androidx.media3 (ExoPlayer) + okhttp (ExoPlayer
//   descarga por OkHttp).
package com.pulso.app;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.datasource.okhttp.OkHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;

@CapacitorPlugin(name = "PulsoAudio")
public class PulsoAudioPlugin extends Plugin {

    // La sesión de medios es estática para que el servicio en primer
    // plano pueda leer su token al armar la notificación MediaStyle.
    private static MediaSessionCompat mediaSession;
    private static PulsoAudioPlugin instance;
    private static boolean serviceStarted = false;

    // Reproductor nativo (una sola instancia para toda la app).
    private static ExoPlayer player;
    private static String currentUrl;

    // Cliente OkHttp para que ExoPlayer descargue el audio.
    // SIN callTimeout: un stream largo no puede tener límite de llamada
    // total, lo cortaría a los N segundos; solo connect/read (10 s).
    private static final OkHttpClient PLAYER_HTTP = new OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .build();

    public static MediaSessionCompat.Token getSessionToken() {
        return mediaSession != null ? mediaSession.getSessionToken() : null;
    }

    public static void setServiceStarted(boolean started) {
        serviceStarted = started;
    }

    /** El servicio reenvía aquí las acciones de la notificación.
        Pausa/reproducción: actúan SIEMPRE sobre el reproductor por
        los transport controls de la sesión, aunque la WebView esté
        muerta (antes solo se reenviaba a la web con onMediaAction y
        el reproductor nunca se enteraba). Los callbacks onPlay/onPause
        de la sesión ya avisan a la web con "mediaControl" para que
        sincronice su estado. next/previous: con instancia, la cola
        la lleva la web y solo se le avisan; sin instancia, van por
        los transport controls igual que play/pausa. Sin sesión, no
        se hace nada. */
    public static void dispatchMediaAction(String action) {
        if ("play".equals(action) || "pause".equals(action)) {
            if (mediaSession != null && mediaSession.getController() != null) {
                if ("play".equals(action)) mediaSession.getController().getTransportControls().play();
                else mediaSession.getController().getTransportControls().pause();
            }
            return;
        }
        if ("next".equals(action) || "previous".equals(action)) {
            if (instance != null) {
                instance.onMediaAction(action);
            } else if (mediaSession != null && mediaSession.getController() != null) {
                // WebView muerta: la web no puede avanzar la cola,
                // así que el salto va por los transport controls de
                // la sesión (igual que play/pausa).
                if ("next".equals(action)) mediaSession.getController().getTransportControls().skipToNext();
                else mediaSession.getController().getTransportControls().skipToPrevious();
            }
            return;
        }
        if (instance != null) instance.onMediaAction(action);
    }

    /** Al quitar la app de recientes: pausa el reproductor y marca el
        servicio como parado (el servicio luego se para a sí mismo con
        stopSelf). La bandera va ANTES de pausar: al pausar dispara
        onIsPlayingChanged y con la bandera ya en false no se
        re-arranca el servicio. */
    public static void stopPlaybackOnTaskRemoved() {
        serviceStarted = false;
        if (player != null) player.pause();
    }

    @Override
    public void load() {
        instance = this;
    }

    @Override
    protected void handleOnDestroy() {
        // El puente se destruye (la Activity se recrea o se cierra):
        // la instancia vieja no debe seguir recibiendo acciones de
        // medios. Pausa/reproducción ya no dependen de ella (usan la
        // sesión), así que limpiarla es seguro.
        instance = null;
    }

    private void onMediaAction(String action) {
        JSObject data = new JSObject();
        data.put("action", action);
        notifyListeners("mediaControl", data);
    }

    private void ensureSession() {
        if (mediaSession != null) return;
        // Contexto de la aplicación, no de la Activity: la sesión es
        // estática y retener la Activity destruida al reabrir la app
        // dejaba la app fuera ("me sacó de la aplicación").
        Context ctx = getContext().getApplicationContext();
        mediaSession = new MediaSessionCompat(ctx, "PulsoAudio");
        mediaSession.setCallback(new MediaSessionCompat.Callback() {
            // Botones físicos / Bluetooth: mueven el reproductor
            // directo y avisan a la web para sincronizar su estado.
            @Override public void onPlay() {
                if (player != null && currentUrl != null) {
                    player.play();
                    try { startServiceFor(currentTitle(), currentArtist(), true); } catch (Exception ignored) { /* el audio sigue sin servicio */ }
                }
                onMediaAction("play");
            }
            @Override public void onPause() {
                if (player != null) player.pause();
                onMediaAction("pause");
            }
            @Override public void onSkipToNext() { onMediaAction("next"); }
            @Override public void onSkipToPrevious() { onMediaAction("previous"); }
        });
        mediaSession.setActive(true);
    }

    private void updatePlaybackState(boolean playing) {
        if (mediaSession == null) return;
        int state = playing ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED;
        PlaybackStateCompat playbackState = new PlaybackStateCompat.Builder()
            .setActions(PlaybackStateCompat.ACTION_PLAY | PlaybackStateCompat.ACTION_PAUSE
                | PlaybackStateCompat.ACTION_SKIP_TO_NEXT | PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS)
            .setState(state, PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN, 1.0f)
            .build();
        mediaSession.setPlaybackState(playbackState);
    }

    private void applyMedia(String title, String artist, boolean playing) {
        ensureSession();
        MediaMetadataCompat metadata = new MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, artist)
            .build();
        mediaSession.setMetadata(metadata);
        updatePlaybackState(playing);
    }

    // Mensaje de error con la CADENA de causas, no solo
    // error.getMessage() ("Source error"). Si la causa es
    // InvalidResponseCodeException, lleva su código HTTP
    // ("Source error ← HTTP 403"); si es de red, el mensaje de la
    // causa ("Source error ← Unable to resolve host"). Las URLs que
    // aparezcan se enmascaran como "(url)" y se recorta a ~200
    // caracteres: la URL completa nunca llega a la web.
    private String detailedErrorMessage(PlaybackException error) {
        StringBuilder sb = new StringBuilder();
        String msg = error.getMessage();
        sb.append(msg != null && !msg.isEmpty() ? msg : "error");
        Throwable cause = error.getCause();
        int depth = 0;
        while (cause != null && depth < 3) {
            if (cause instanceof HttpDataSource.InvalidResponseCodeException) {
                HttpDataSource.InvalidResponseCodeException irce =
                        (HttpDataSource.InvalidResponseCodeException) cause;
                sb.append(" ← HTTP ").append(irce.responseCode);
                break;
            }
            String cm = cause.getMessage();
            if (cm != null && !cm.isEmpty() && !sb.toString().contains(cm)) {
                sb.append(" ← ").append(cm);
            }
            cause = cause.getCause();
            depth++;
        }
        String out = sb.toString().replaceAll("https?://\\S+", "(url)");
        if (out.length() > 200) out = out.substring(0, 200);
        return out;
    }

    private void ensurePlayer() {
        if (player != null) return;
        // Contexto de la aplicación, no de la Activity: el reproductor
        // es estático y retener la Activity destruida al reabrir la
        // app dejaba la app fuera ("me sacó de la aplicación").
        Context ctx = getContext().getApplicationContext();
        // ExoPlayer descarga por OkHttp en vez de su HttpDataSource
        // por defecto. DefaultDataSource delega http/https a OkHttp
        // y deja las URLs locales (content://, file://) con sus
        // fuentes de siempre: las canciones locales no pasan por
        // OkHttp.
        DataSource.Factory dataSourceFactory = new DefaultDataSource.Factory(
                ctx, new OkHttpDataSource.Factory(PLAYER_HTTP)
                        .setUserAgent("Mozilla/5.0"));
        ExoPlayer p = new ExoPlayer.Builder(ctx)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(dataSourceFactory))
                .build();
        // Pantalla apagada: sin wake mode el reproductor no mantiene
        // despiertos CPU ni WiFi y el audio se corta al apagar
        // la pantalla. NETWORK mantiene ambos mientras carga y suena;
        // el lock se suelta solo al pausar o parar.
        p.setWakeMode(C.WAKE_MODE_NETWORK);
        AudioAttributes attrs = new AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.CONTENT_TYPE_MUSIC)
            .build();
        p.setAudioAttributes(attrs, true);
        p.setHandleAudioBecomingNoisy(true);
        p.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_ENDED) {
                    JSObject data = new JSObject();
                    data.put("type", "ended");
                    notifyListeners("playerEvent", data);
                }
            }
            @Override
            public void onPlayerError(PlaybackException error) {
                JSObject data = new JSObject();
                data.put("type", "error");
                data.put("message", detailedErrorMessage(error));
                notifyListeners("playerEvent", data);
                if (instance == null) {
                    // WebView muerta: nadie recibe el evento ni para
                    // el servicio, y la notificación quedaría en
                    // «Sonando» sin audio. Se para el reproductor y
                    // el servicio directo (misma lógica que al
                    // quitar la app de recientes).
                    stopPlaybackOnTaskRemoved();
                }
            }
            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                // La sesión y la notificación siguen el estado REAL
                // del reproductor, no solo el estado de la web.
                try {
                    updatePlaybackState(isPlaying);
                    // Al pausar NO se re-arranca el servicio: pausar
                    // dispara este callback y pausePlayer() está
                    // parando el servicio justo ahora; re-arrancarlo
                    // aquí dejaba la notificación viva con el audio
                    // parado. Solo al sonar se actualiza la
                    // notificación (el arranque lo hacen playUrl y
                    // onPlay con startServiceFor).
                    if (isPlaying && serviceStarted) {
                        Intent intent = new Intent(getContext(), AudioForegroundService.class);
                        intent.setAction(AudioForegroundService.ACTION_UPDATE);
                        intent.putExtra(AudioForegroundService.EXTRA_TITLE, currentTitle());
                        intent.putExtra(AudioForegroundService.EXTRA_ARTIST, currentArtist());
                        intent.putExtra(AudioForegroundService.EXTRA_PLAYING, isPlaying);
                        getContext().startService(intent);
                    }
                } catch (Exception ignored) { /* noop */ }
            }
        });
        player = p;
    }

    private void startServiceFor(String title, String artist, boolean playing) {
        Context ctx = getContext();
        Intent intent = new Intent(ctx, AudioForegroundService.class);
        intent.putExtra(AudioForegroundService.EXTRA_TITLE, title);
        intent.putExtra(AudioForegroundService.EXTRA_ARTIST, artist);
        intent.putExtra(AudioForegroundService.EXTRA_PLAYING, playing);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ctx.startForegroundService(intent);
        } else {
            ctx.startService(intent);
        }
        serviceStarted = true;
    }

    private String currentTitle() {
        if (mediaSession == null || mediaSession.getController() == null
            || mediaSession.getController().getMetadata() == null) return "PULSO";
        String t = mediaSession.getController().getMetadata().getString(MediaMetadataCompat.METADATA_KEY_TITLE);
        return t != null ? t : "PULSO";
    }

    private String currentArtist() {
        if (mediaSession == null || mediaSession.getController() == null
            || mediaSession.getController().getMetadata() == null) return "PULSO";
        String a = mediaSession.getController().getMetadata().getString(MediaMetadataCompat.METADATA_KEY_ARTIST);
        return a != null ? a : "PULSO";
    }

    /** Arranca el servicio en primer plano con el título que suena.
        (Compatibilidad: el servicio también se arranca desde playUrl.) */
    @PluginMethod
    public void startAudio(PluginCall call) {
        String title = call.getString("title", "PULSO");
        try {
            applyMedia(title, "PULSO", true);
            startServiceFor(title, "PULSO", true);
        } catch (Exception e) {
            call.reject("No se pudo arrancar el servicio de audio en primer plano: " + e.getMessage(), "START_FAILED");
            return;
        }
        JSObject result = new JSObject();
        result.put("started", true);
        call.resolve(result);
    }

    @PluginMethod
    public void stopAudio(PluginCall call) {
        try {
            // La sesión queda activa en PAUSA con su metadata: así la
            // pantalla de bloqueo sigue ofreciendo reanudar (tarjeta de
            // medios) aunque el servicio ya no esté corriendo.
            applyMedia(currentTitle(), currentArtist(), false);
        } catch (Exception ignored) { /* noop */ }
        try {
            getContext().stopService(new Intent(getContext(), AudioForegroundService.class));
        } catch (Exception ignored) { /* ya estaba parado: no pasa nada */ }
        serviceStarted = false;
        JSObject result = new JSObject();
        result.put("stopped", true);
        call.resolve(result);
    }

    /** Reproduce una URL local (content:// o file://). Idempotente
        con la misma URL: si ya suena, no la reinicia; si está en
        pausa, reanuda (tras terminar, vuelve a empezar). */
    @PluginMethod
    public void playUrl(PluginCall call) {
        String url = call.getString("url", "");
        String title = call.getString("title", "PULSO");
        String artist = call.getString("artist", "PULSO");
        if (url == null || url.isEmpty()) {
            call.reject("Sin URL de audio");
            return;
        }
        try {
            ensurePlayer();
            ensureSession();
            if (url.equals(currentUrl) && player.getPlaybackState() != Player.STATE_IDLE) {
                if (player.getPlaybackState() == Player.STATE_ENDED) player.seekTo(0);
                if (!player.isPlaying()) {
                    player.play();
                    startServiceFor(title, artist, true);
                }
                call.resolve();
                return;
            }
            currentUrl = url;
            player.setMediaItem(MediaItem.fromUri(Uri.parse(url)));
            player.prepare();
            player.play();
            applyMedia(title, artist, true);
            startServiceFor(title, artist, true);
            call.resolve();
        } catch (Exception e) {
            call.reject("No se pudo reproducir: " + e.getMessage());
        }
    }

    /** Pausa el reproductor nativo y para el servicio. */
    @PluginMethod
    public void pausePlayer(PluginCall call) {
        try {
            if (player != null) player.pause();
            try {
                getContext().stopService(new Intent(getContext(), AudioForegroundService.class));
            } catch (Exception ignored) { /* ya estaba parado */ }
            serviceStarted = false;
            applyMedia(currentTitle(), currentArtist(), false);
            call.resolve();
        } catch (Exception e) {
            call.reject("No se pudo pausar: " + e.getMessage());
        }
    }

    /** Adelantar / atrasar (milisegundos). */
    @PluginMethod
    public void seekTo(PluginCall call) {
        int ms = call.getInt("positionMs", 0);
        try {
            if (player != null) player.seekTo(ms);
            call.resolve();
        } catch (Exception e) {
            call.reject("No se pudo adelantar: " + e.getMessage());
        }
    }

    /** Posición actual y duración (para la barrita de minutos). */
    @PluginMethod
    public void getPosition(PluginCall call) {
        JSObject result = new JSObject();
        if (player != null) {
            result.put("positionMs", (int) player.getCurrentPosition());
            long d = player.getDuration();
            result.put("durationMs", d == C.TIME_UNSET ? 0 : (int) d);
            result.put("playing", player.isPlaying());
        } else {
            result.put("positionMs", 0);
            result.put("durationMs", 0);
            result.put("playing", false);
        }
        call.resolve(result);
    }

    /** Actualiza título/artista/estado en la sesión y, si el servicio
        está corriendo, le pide reconstruir la notificación. */
    @PluginMethod
    public void updateMedia(PluginCall call) {
        String title = call.getString("title", "PULSO");
        String artist = call.getString("artist", "PULSO");
        boolean playing = call.getBoolean("playing", false);
        try {
            applyMedia(title, artist, playing);
            if (serviceStarted) {
                Intent intent = new Intent(getContext(), AudioForegroundService.class);
                intent.setAction(AudioForegroundService.ACTION_UPDATE);
                intent.putExtra(AudioForegroundService.EXTRA_TITLE, title);
                intent.putExtra(AudioForegroundService.EXTRA_ARTIST, artist);
                intent.putExtra(AudioForegroundService.EXTRA_PLAYING, playing);
                getContext().startService(intent);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("No se pudo actualizar la sesión de medios: " + e.getMessage());
        }
    }
}

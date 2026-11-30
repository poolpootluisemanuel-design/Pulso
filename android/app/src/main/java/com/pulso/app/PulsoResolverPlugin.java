// Plugin nativo "PulsoResolver" (P1, 2026-11-30): resuelve la URL directa
// de audio de un video de YouTube desde el propio teléfono, hablando
// directo con YouTube (youtubei/v1/player) con la IP residencial del
// teléfono, en vez de pedirle la URL al extractor del VPS (IP Hetzner
// bloqueada por YouTube). Hallazgo de P0: 28/28 presets resolvieron
// con el cliente iOS a la primera, sin PO token ni descifrador, así
// que este plugin NO mintea PO token ni descifra firmas por ahora:
// solo pide el `player` y se queda con el formato de audio que traiga
// URL directa. Si YouTube deja de devolver URLs directas, el plugin
// rechaza con un código claro (sabr-only / no-direct-url) y la web
// cae al VPS como antes.
//
// - P1.4: la URL elegida se verifica con un Range GET corto antes
//   de devolverla (código HTTP real: 206/200 buena, 403/404
//   rechazada, sin conexión si falló la red). Si falla, se prueba el
//   siguiente cliente; si todas fallan, se devuelve la primera con
//   su estado de verificación (urlCheck) para el diagnóstico.
//
// - P1.6: el resultado lleva urlHash (primeros 8 hex del SHA-256
//   de la URL resuelta/verificada) para compararlo con el hash de
//   la URL que pidió el reproductor (PulsoAudioPlugin): si difieren,
//   la URL se alteró al cruzar el puente Capacitor.
//
// - P1.8: el resultado lleva además proxyUrl (URL local
//   http://127.0.0.1:<puerto>/audio/<token> del proxy
//   PulsoAudioProxy) para que ExoPlayer baje el audio por la
//   conexión del resolver en vez de pedirlo directo a googlevideo
//   (donde recibe 403 aunque la URL verifique 206). Opcional: si
//   el proxy no se pudo levantar, no hay proxyUrl y todo sigue
//   como en P1.7 (URL directa + verificación + hash + ipFamily).
// - P1.10: el audio baja por la MISMA conexión que verifica
//   206. La petición que verifica (Range abierto bytes=0-) ES la
//   que trae el audio: el resolver abre el stream con VERIFY_HTTP
//   y lo ENTREGA al proxy sin cerrarlo (Response viva). P1.9
//   demostró que el pool NO reutiliza la conexión de la
//   verificación (googlevideo la cierra) y que el fetch propio del
//   proxy abría una conexión NUEVA con otro egress/IP -> 403. Por
//   eso la verificación separada 0-4095 desaparece: verificar y
//   abrir el stream son la misma petición, y no se abre una segunda
//   conexión para el arranque. Si abrir el stream falla (403/5xx/
//   red), el resolve sigue devolviendo URL + proxyUrl como antes
//   (fetch del proxy como en P1.9) y el diagnóstico lo refleja
//   (sin «stream único»). VERIFY_HTTP ya NO lleva callTimeout:
//   un stream largo no puede tener límite de llamada total (lo
//   cortaría a los 5 s); readTimeout 30 s cubre huecos sin datos
//   a mitad del stream (una pausa larga no lo dispara: el timeout
//   es por lectura, no desde la última lectura).
// - Escalera de clientes (orden fijado por P0, NO el de la spec):
//   iOS -> ANDROID -> WEB -> VISIONOS. Se devuelve el primer cliente
//   con playability OK y URL directa de audio. Un cliente OK pero solo
//   SABR (formatos de audio sin URL) no vale: se pasa al siguiente.
// - Formato elegido: itag 140 (AAC) si trae URL; si no, el de mayor
//   bitrate con URL directa.
// - Clave Innertube AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8: es la
//   clave PÚBLICA de Innertube (la misma de youtubei.js y yt-dlp),
//   no un secreto: va embebida, sin variables de entorno.
// - Sin cuentas, sin cookies, sin sesión de Google, sin guardar nada
//   en disco. La URL resuelta se devuelve al momento de sonar y NO
//   se cachea (las URLs de googlevideo caducan).
// - La red VA EN HILO DE FONDO (Executor propio): los métodos
//   @PluginMethod corren en el hilo principal y una llamada de red
//   ahí daría NetworkOnMainThreadException. call.resolve() /
//   call.reject() desde ese hilo lo permite Capacitor.
// - Registro: MainActivity registra PulsoResolverPlugin antes de
//   super.onCreate, igual que los otros 4 plugins propios.
// - Dependencia: okhttp 4.12.0 (android/app/build.gradle).
// - No toca PulsoAudioPlugin, AudioForegroundService, el Manifest ni
//   la firma del APK.
package com.pulso.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import okhttp3.ConnectionPool;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "PulsoResolver")
public class PulsoResolverPlugin extends Plugin {

    private static final String PLAYER_URL =
            "https://www.youtube.com/youtubei/v1/player?key=AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
    private static final MediaType JSON_MEDIA = MediaType.get("application/json; charset=utf-8");

    // ~10 s por cliente (callTimeout de HTTP). El total NO está
    // acotado a ~30 s (reintento P1.10, O1): el corte a los 28 s
    // (TOTAL_BUDGET_MS - 2 s) solo impide ARRANCAR otro cliente; el
    // último arrancado puede correr su postPlayer (HTTP, callTimeout
    // 10 s) y luego su apertura de stream (VERIFY_HTTP sin callTimeout:
    // connect 5 s + read 30 s) y el peor caso real es ≈ 28 s + 10 s +
    // 35 s ≈ 73 s en el EXECUTOR monohilo. La carrera a 40 s de la web
    // lo corta antes y cae al extractor del VPS.
    private static final int PER_CLIENT_TIMEOUT_SEC = 10;
    private static final long TOTAL_BUDGET_MS = 30000;

    // Verificación de URL (P1.4) y apertura del stream (P1.10):
    // un Range GET por cliente. En P1.4 era un tramo corto cerrado
    // (bytes=0-4095) que solo importaba por sus headers; en P1.10
    // la petición ES el stream (Range abierto bytes=0-) y su cuerpo
    // es el audio, así que va SIN callTimeout (ver VERIFY_HTTP).

    // Un solo hilo de fondo para todas las resoluciones (una canción
    // a la vez, como la cola de MusicPlayer): sin patrón previo en
    // los plugins actuales, este es el primero.
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    private static final OkHttpClient HTTP = new OkHttpClient.Builder()
            .connectTimeout(PER_CLIENT_TIMEOUT_SEC, TimeUnit.SECONDS)
            .readTimeout(PER_CLIENT_TIMEOUT_SEC, TimeUnit.SECONDS)
            .callTimeout(PER_CLIENT_TIMEOUT_SEC, TimeUnit.SECONDS)
            .build();

    // P1.9: pool de conexiones compartido con el proxy
    // (PulsoAudioProxy): VERIFY_HTTP y el proxy usan el MISMO pool.
    // P1.10: el pool ya no es lo que salva el arranque (la
    // verificación y el stream son la misma petición, sin segunda
    // conexión), pero sigue compartido para el fetch de respaldo
    // del proxy. Compartir el pool —y no el cliente— es lo viable
    // limpio: HTTP lleva callTimeout (10 s) y un stream largo no
    // puede tener límite de llamada total.
    // CORRECCIÓN F1 (reintento P1.9): este campo VA ANTES de
    // VERIFY_HTTP. Java inicializa los campos estáticos en orden
    // textual (JLS §12.4.2): si VERIFY_HTTP se inicializara
    // primero, SHARED_POOL aún valdría null y
    // Builder.connectionPool(null) lanzaría NullPointerException
    // (OkHttp 4.12 no admite null) -> ExceptionInInitializerError
    // al cargar la clase y muerte de TODO el resolver.
    private static final ConnectionPool SHARED_POOL =
            new ConnectionPool(5, 5, TimeUnit.MINUTES);

    // Cliente para verificar la URL y abrir el stream de audio
    // (P1.4 + P1.10): timeout corto de conexión, 30 s por lectura.
    // P1.9: comparte el pool de conexiones con el proxy
    // (SHARED_POOL, declarado ARRIBA por F1).
    // P1.10: SIN callTimeout. La petición que verifica (206) ES el
    // stream de audio: su cuerpo se lee durante toda la canción y
    // un callTimeout lo cortaría a los N segundos (el de 5 s de
    // P1.4 mataba el stream). Sin callTimeout, el peor caso de la
    // apertura es connect (5 s) + primera lectura (30 s); en red
    // sana los headers llegan en <2 s y la carrera a 40 s de la web
    // lo corta antes del peor caso y cae al extractor del VPS.
    // El readTimeout se mantiene en 30 s a propósito (reintento
    // P1.10, O1): también rige los huecos a mitad de stream durante
    // toda la canción, y bajarlo mataría el audio en red lenta; el
    // coste es solo un peor caso de resolución más largo, ya
    // acotado por la carrera de 40 s.
    private static final OkHttpClient VERIFY_HTTP = new OkHttpClient.Builder()
            .connectionPool(SHARED_POOL)
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .build();

    /** Pool de conexiones del resolver para el proxy (P1.9). */
    public static ConnectionPool sharedConnectionPool() {
        return SHARED_POOL;
    }

    /** Configuración de un cliente Innertube de la escalera. */
    private static final class ClientCfg {
        final String name;
        final String clientName;
        final String clientVersion;
        final String[][] extra; // pares clave/valor extra del context.client

        ClientCfg(String name, String clientName, String clientVersion, String[][] extra) {
            this.name = name;
            this.clientName = clientName;
            this.clientVersion = clientVersion;
            this.extra = extra;
        }
    }

    // Contextos copiados del probe P0 (que resolvió 28/28 en el A56).
    // iOS primero: es el que devolvió URL directa a la primera.
    private static final ClientCfg[] CLIENTS = new ClientCfg[]{
            new ClientCfg("iOS", "iOS", "20.11.6", new String[][]{
                    {"deviceModel", "iPhone10,4"},
                    {"osName", "iOS"},
                    {"osVersion", "16.7.7.20H330"},
            }),
            new ClientCfg("ANDROID", "ANDROID", "21.03.36", new String[][]{
                    {"androidSdkVersion", "36"},
            }),
            new ClientCfg("WEB", "WEB", "2.20260623.01.00", new String[][]{}),
            new ClientCfg("VISIONOS", "VISIONOS", "1.02", new String[][]{
                    {"deviceMake", "Apple"},
                    {"deviceModel", "RealityDevice17,1"},
                    {"osName", "visionOS"},
                    {"osVersion", "26.5.23O471"},
            }),
    };

    /** Fallo de resolución con código para la web (ver resolve()). */
    private static final class ResolverException extends Exception {
        final String code;

        ResolverException(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    /** Resuelve un video a su URL directa de audio.
        Devuelve { url, title, author, durationSec, thumbnail, client,
        itag, mimeType, bitrate, urlCheck, urlHash, ipFamily, proxyUrl,
        singleStream } o rechaza con código:
        "invalid-video-id" | "network" | "sabr-only" | "no-direct-url".
        urlCheck (P1.4) es el código HTTP de la verificación Range GET
        de la URL ("206", "403", ...) o "sin-conexion" si falló la red.
        urlHash (P1.6) son los primeros 8 hex del SHA-256 de la URL
        resuelta/verificada, para compararla con la que pide el
        reproductor sin mostrar nunca la URL completa.
        ipFamily (P1.7) es la familia ("v4" o "v6") de la IP del
        parámetro "ip" de la URL resuelta: la IP que vio YouTube al
        resolver. Solo la familia, nunca el valor de la IP. Ausente
        si la URL no trae el parámetro o no se puede determinar.
        proxyUrl (P1.8) es la URL local del proxy
        (http://127.0.0.1:<puerto>/audio/<token>) para que ExoPlayer
        baje el audio por la conexión del resolver; ausente si el
        proxy no se pudo levantar (entonces se usa la URL directa
        como antes). El <audio> web sigue usando la URL directa.
        singleStream (P1.10) es true solo cuando el proxy sirve el
        audio desde el stream VIVO que abrió esta resolución (la
        misma conexión que verificó 206); ausente o false cuando el
        proxy tiene que hacer su propio fetch (P1.9) porque abrir el
        stream falló. */
    @PluginMethod
    public void resolve(PluginCall call) {
        String videoId = call.getString("videoId", "");
        if (videoId == null || videoId.trim().isEmpty()) {
            call.reject("videoId vacío", "invalid-video-id");
            return;
        }
        final String id = videoId.trim();
        EXECUTOR.execute(() -> {
            try {
                call.resolve(resolveSync(id));
            } catch (ResolverException e) {
                call.reject(e.getMessage(), e.code);
            } catch (Exception e) {
                call.reject("Error inesperado resolviendo el video: " + e.getMessage(), "no-direct-url");
            }
        });
    }

    /** Recorre la escalera hasta el primer cliente con URL directa
        que además abra el stream de audio (P1.10): la petición
        Range bytes=0- que devuelve 206 ES la verificación y su
        cuerpo ES el audio (misma conexión, sin segunda petición
        para el arranque). Si todas las URLs fallan, devuelve la del
        primer cliente que resolvió (con su estado de verificación),
        para no empeorar el comportamiento actual. */
    private JSObject resolveSync(String videoId) throws ResolverException {
        long started = System.currentTimeMillis();
        StringBuilder notes = new StringBuilder();
        boolean sawSabrOnly = false;
        boolean sawNetworkError = false;
        boolean sawOk = false;
        JSObject fallback = null; // primer cliente con URL, por si todas fallan la verificación

        for (ClientCfg client : CLIENTS) {
            if (System.currentTimeMillis() - started > TOTAL_BUDGET_MS - 2000) {
                notes.append("tiempo total agotado antes de ").append(client.name).append("; ");
                break;
            }
            try {
                JSONObject player = postPlayer(client, videoId);
                JSONObject playability = player.optJSONObject("playabilityStatus");
                String status = playability != null ? playability.optString("status", "?") : "?";
                String reason = playability != null ? playability.optString("reason", "") : "";
                if (!"OK".equals(status)) {
                    notes.append(client.name).append(": ").append(status);
                    if (!reason.isEmpty()) notes.append(" (").append(reason).append(")");
                    notes.append("; ");
                    continue;
                }
                sawOk = true;
                JSONObject streaming = player.optJSONObject("streamingData");
                JSONArray adaptive = streaming != null ? streaming.optJSONArray("adaptiveFormats") : null;
                int audioCount = 0;
                JSONObject best = null;      // mejor formato CON url (máx. bitrate)
                JSONObject itag140 = null;   // itag 140 AAC con url, si existe
                if (adaptive != null) {
                    for (int i = 0; i < adaptive.length(); i++) {
                        JSONObject f = adaptive.optJSONObject(i);
                        if (f == null) continue;
                        if (!f.optString("mimeType", "").contains("audio")) continue;
                        audioCount++;
                        if (!f.has("url")) continue; // sin URL directa: SABR o con firma
                        if (f.optInt("itag", 0) == 140) itag140 = f;
                        if (best == null || f.optInt("bitrate", 0) > best.optInt("bitrate", 0)) best = f;
                    }
                }
                JSONObject chosen = itag140 != null ? itag140 : best;
                if (chosen != null) {
                    // P1.10: abrir el stream ES verificar la URL.
                    // La petición Range bytes=0- con 206 trae el
                    // audio en su cuerpo (misma conexión); si da
                    // 403/404 o falla la red, se prueba el siguiente
                    // cliente como antes.
                    StreamOpen open = openAudioStream(chosen.optString("url", ""));
                    String check = open.code < 0 ? "sin-conexion" : String.valueOf(open.code);
                    if (open.response != null) {
                        return buildResult(videoId, player, client.name, chosen, check, open.response);
                    }
                    // URL rechazada o sin conexión: se guarda como
                    // respaldo y se prueba el siguiente cliente.
                    if (fallback == null) {
                        fallback = buildResult(videoId, player, client.name, chosen, check, null);
                    }
                    notes.append(client.name).append(": URL ").append(check).append("; ");
                    continue;
                }
                if (audioCount > 0) {
                    // OK con formatos de audio pero ninguno con URL
                    // directa: SABR. Se prueba el siguiente cliente.
                    sawSabrOnly = true;
                    notes.append(client.name).append(": OK sin URL directa (SABR); ");
                } else {
                    notes.append(client.name).append(": OK sin formatos de audio; ");
                }
            } catch (IOException e) {
                sawNetworkError = true;
                notes.append(client.name).append(": red (")
                        .append(e.getClass().getSimpleName()).append("); ");
            } catch (JSONException e) {
                notes.append(client.name).append(": respuesta no válida; ");
            }
        }

        // P1.4: si ningún cliente verificó bien, se devuelve la URL
        // del primero que resolvió (con su estado de verificación):
        // el fallback al VPS y los reintentos de la web siguen intactos.
        if (fallback != null) {
            return fallback;
        }

        String detail = notes.toString().trim();
        if (sawSabrOnly) {
            throw new ResolverException("sabr-only",
                    "YouTube solo devolvió audio SABR (sin URL directa) en este teléfono. " + detail);
        }
        if (sawNetworkError && !sawOk) {
            throw new ResolverException("network",
                    "Sin respuesta de YouTube desde el teléfono. " + detail);
        }
        throw new ResolverException("no-direct-url",
                "Ningún cliente devolvió audio con URL directa. " + detail);
    }

    /** POST youtubei/v1/player para un cliente y devuelve el JSON. */
    private JSONObject postPlayer(ClientCfg client, String videoId) throws IOException, JSONException {
        JSONObject contextClient = new JSONObject();
        contextClient.put("clientName", client.clientName);
        contextClient.put("clientVersion", client.clientVersion);
        contextClient.put("hl", "es");
        contextClient.put("gl", "MX");
        for (String[] pair : client.extra) {
            if ("androidSdkVersion".equals(pair[0])) {
                contextClient.put(pair[0], Integer.parseInt(pair[1]));
            } else {
                contextClient.put(pair[0], pair[1]);
            }
        }
        JSONObject body = new JSONObject();
        body.put("context", new JSONObject().put("client", contextClient));
        body.put("videoId", videoId);

        Request request = new Request.Builder()
                .url(PLAYER_URL)
                .header("Content-Type", "application/json")
                .header("User-Agent", "Mozilla/5.0")
                .post(RequestBody.create(body.toString(), JSON_MEDIA))
                .build();
        try (Response resp = HTTP.newCall(request).execute()) {
            if (!resp.isSuccessful()) throw new IOException("HTTP " + resp.code());
            String text = resp.body() != null ? resp.body().string() : "";
            return new JSONObject(text);
        }
    }

    /** Resultado de abrir el stream (P1.10): el código HTTP y, si
        es 2xx, la respuesta VIVA (sin cerrar). Quien la recibe es
        dueño de cerrarla (el proxy, al registrar el stream). */
    private static final class StreamOpen {
        final int code;
        final Response response; // viva solo si code es 2xx; null en otro caso

        StreamOpen(int code, Response response) {
            this.code = code;
            this.response = response;
        }
    }

    /** Apertura del stream de audio (P1.10): Range GET abierto
        (bytes=0-) con VERIFY_HTTP. La petición que verifica (206)
        ES la que trae el audio: no hay una segunda petición para
        el arranque (P1.9 demostró que el pool no reutiliza la
        conexión de la verificación y el fetch del proxy abría una
        conexión nueva -> 403). Devuelve el código HTTP (206/200 =
        buena; 403/404 = rechazada) o -1 si hubo error de red/
        timeout, y la respuesta VIVA solo si es 2xx con cuerpo: NO
        se cierra aquí; el proxy es dueño de cerrarla cuando la
        sesión termina. En cualquier otro caso la respuesta se
        cierra aquí mismo y response es null. El cuerpo se lee SOLO
        desde la sesión del proxy (bajo su lock): nunca se lee aquí
        ni desde otro hilo. */
    private StreamOpen openAudioStream(String url) {
        if (url == null || url.isEmpty()) return new StreamOpen(-1, null);
        Request request = new Request.Builder()
                .url(url)
                .header("Range", "bytes=0-")
                .header("User-Agent", "Mozilla/5.0")
                .get()
                .build();
        Response resp;
        try {
            resp = VERIFY_HTTP.newCall(request).execute();
        } catch (IOException e) {
            return new StreamOpen(-1, null);
        }
        int code = resp.code();
        if (code >= 200 && code < 300 && resp.body() != null) {
            return new StreamOpen(code, resp); // VIVA: no cerrar
        }
        resp.close();
        return new StreamOpen(code, null);
    }

    // P1.6 (solo diagnóstico): primeros 8 hex del SHA-256 de una
    // URL: comparan URLs sin guardarlas ni mostrarlas nunca.
    private static String shortHash(String value) {
        if (value == null || value.isEmpty()) return "";
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(value.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (int i = 0; i < 4; i++) hex.append(String.format("%02x", digest[i] & 0xFF));
            return hex.toString();
        } catch (Exception ignored) {
            return "";
        }
    }

    // P1.7 (solo diagnóstico): familia de la IP del parámetro "ip"
    // de la URL resuelta (la IP que vio YouTube al resolver): "v4"
    // o "v6", o null si no hay parámetro o no se puede determinar.
    // Nunca se devuelve el valor de la IP, solo su familia.
    // InetAddress.getByName sobre un literal IP no hace consulta
    // DNS: solo lo parsea (y lanza si no es una IP válida).
    private static String ipFamilyOfUrl(String url) {
        if (url == null || url.isEmpty()) return null;
        try {
            HttpUrl parsed = HttpUrl.parse(url);
            if (parsed == null) return null;
            String ip = parsed.queryParameter("ip");
            if (ip == null || ip.isEmpty()) return null;
            InetAddress address = InetAddress.getByName(ip);
            return address instanceof Inet4Address ? "v4" : "v6";
        } catch (Exception ignored) {
            return null;
        }
    }

    /** Arma el resultado con la URL elegida y los metadatos del video.
        audioStream (P1.10) es la respuesta VIVA del stream abierto
        para esta URL, o null si no se abrió (fallback: el proxy hará
        su propio fetch como en P1.9). Si viene stream, se registra
        en el proxy y el resultado lleva singleStream=true; si el
        registro falla, el stream se cierra aquí y se cae al
        proxyUrl por fetch, sin romper el resolve. */
    private JSObject buildResult(String videoId, JSONObject player, String clientName, JSONObject format, String urlCheck, Response audioStream) {
        JSONObject details = player.optJSONObject("videoDetails");
        String title = details != null ? details.optString("title", "") : "";
        String author = details != null ? details.optString("author", "") : "";
        int durationSec = 0;
        if (details != null) {
            try {
                durationSec = Integer.parseInt(details.optString("lengthSeconds", "0"));
            } catch (NumberFormatException ignored) { /* queda 0 */ }
        }
        String mime = format.optString("mimeType", "");
        int semi = mime.indexOf(';');
        if (semi >= 0) mime = mime.substring(0, semi);

        JSObject result = new JSObject();
        result.put("url", format.optString("url", ""));
        result.put("title", title.isEmpty() ? "Video de YouTube" : title);
        result.put("author", author);
        result.put("durationSec", durationSec);
        result.put("thumbnail", "https://i.ytimg.com/vi/" + videoId + "/mqdefault.jpg");
        result.put("client", clientName);
        result.put("itag", format.optInt("itag", 0));
        result.put("mimeType", mime);
        result.put("bitrate", format.optInt("bitrate", 0));
        result.put("urlCheck", urlCheck);
        result.put("urlHash", shortHash(format.optString("url", "")));
        String ipFamily = ipFamilyOfUrl(format.optString("url", ""));
        if (ipFamily != null) result.put("ipFamily", ipFamily);
        // P1.8: URL del proxy local para ExoPlayer (opcional: si el
        // proxy no se pudo levantar, no hay proxyUrl y la web usa la
        // URL directa como en P1.7; nunca rompe el resolve).
        // P1.10: si hay stream vivo, se registra en el proxy (el
        // audio sale de ESA conexión) y el resultado lleva
        // singleStream=true. Si el registro falla, el stream se
        // cierra para no dejar la conexión colgada y se cae al
        // proxyUrl por fetch como en P1.9.
        String upstreamUrl = format.optString("url", "");
        if (audioStream != null) {
            String proxyUrl = PulsoAudioProxy.getInstance().registerStream(upstreamUrl, audioStream);
            if (proxyUrl != null) {
                result.put("proxyUrl", proxyUrl);
                result.put("singleStream", true);
            } else {
                try {
                    audioStream.close();
                } catch (Exception ignored) { /* ya cerrado */ }
                String fetchUrl = PulsoAudioProxy.getInstance().proxyUrlFor(upstreamUrl);
                if (fetchUrl != null) result.put("proxyUrl", fetchUrl);
            }
        } else {
            String proxyUrl = PulsoAudioProxy.getInstance().proxyUrlFor(upstreamUrl);
            if (proxyUrl != null) result.put("proxyUrl", proxyUrl);
        }
        return result;
    }
}

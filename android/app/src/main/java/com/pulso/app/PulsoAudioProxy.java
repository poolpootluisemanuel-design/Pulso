// Proxy local de audio (P1.10, 2026-11-30): servidor HTTP mínimo en
// localhost que sirve el audio de googlevideo por la MISMA conexión
// que el resolver ya verificó con 206.
//
// Por qué: el resolver verifica la URL con OkHttp (206) y el
// parámetro "ip" es v4 y el reproductor ya está forzado a IPv4
// (P1.7), los hashes de URL coinciden (la URL llega intacta) y aun
// así ExoPlayer recibe 403 de googlevideo. La diferencia está en la
// conexión misma (egress por conexión / NAT del operador), no en la
// pila, ni la familia, ni la URL. La única vía robusta es que el
// audio pase por la conexión que SÍ funciona: la del resolver.
// ExoPlayer pide a http://127.0.0.1:<puerto>/audio/<token> y este
// servidor le sirve el audio desde el stream VIVO que abrió el
// resolver (PulsoResolverPlugin.openAudioStream), sin abrir una
// segunda conexión para el arranque.
//
// - P1.10: el stream lo abre el resolver (Range abierto bytes=0-)
//   y se ENTREGA al proxy (registerStream). El proxy lo sirve desde
//   ahí con una ventana deslizante en memoria (ver StreamSession):
//   un seek hacia adelante dentro de lo ya leído se sirve de la
//   ventana; un seek hacia adelante más allá salta bytes en el
//   stream; un seek hacia atrás fuera de la ventana (o con el
//   stream agotado/fallido) hace un fetch propio como en P1.9, que
//   puede dar 403: en ese caso el flujo actual de error + respaldo
//   web sigue igual, sin cambios.
// - NO guarda nada en disco: solo buffers en memoria para el tramo
//   que se sirve. No es una descarga: es un tubo en tiempo real
//   entre googlevideo y ExoPlayer.
// - Soporta el header Range (ExoPlayer adelanta/retrocede): 206 +
//   Content-Range + Content-Length + Content-Type cuando se sabe
//   el total; sin Range, 200 con Content-Length y Content-Type.
//   P1.10: el Range se reenvía tal cual a googlevideo en el fetch
//   de respaldo (ya NO se reescribe bytes=0- a bytes=0-4095: ese
//   tramo corto era el de la verificación, que ahora ES el stream).
// - Puerto efímero (ServerSocket con puerto 0, lo elige el SO) en
//   127.0.0.1: sin colisiones con puertos fijos y sin exponer nada
//   fuera del teléfono. Si no se puede abrir, proxyUrlFor() /
//   registerStream() devuelven null y el resolve sigue devolviendo
//   la URL directa como antes: el proxy es un extra, no un requisito.
// - Una URL por token: el token son los primeros 8 hex del SHA-256
//   de la URL de googlevideo (el mismo shortHash de P1.6). Así la
//   siguiente canción puede resolverse mientras la actual aún se
//   sirve: cada token apunta a su propia URL y a su propia sesión.
//   El mapa guarda las últimas 8 URLs/sesiones registradas.
// - El servidor vive mientras la app vive (singleton estático): el
//   servicio en primer plano mantiene el proceso en segundo plano.
//   Una petición por conexión (Connection: close): simple y robusto,
//   ExoPlayer/OkHttp lo maneja abriendo otra conexión por tramo.
// - P1.9: el proxy reenvía el código real de googlevideo (403 ->
//   403, 500 -> 500) en vez de colapsar todo a 502, así la línea
//   «HTTP jugador:» muestra el código de arriba; si googlevideo
//   devuelve 200 a una petición con Range (ignora el Range), el
//   proxy mismo descarta el prefijo saltando en el stream y sirve
//   el 206 pedido (la duda O1 de P1.9 queda resuelta en el proxy:
//   ya no se confía en que OkHttpDataSource descarte el prefijo);
//   si execute() lanza IOException, 502 con estado en vez de cerrar
//   sin responder.
package com.pulso.app;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;

import okhttp3.ConnectionPool;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

public class PulsoAudioProxy {

    private static final PulsoAudioProxy INSTANCE = new PulsoAudioProxy();

    public static PulsoAudioProxy getInstance() {
        return INSTANCE;
    }

    // Cliente para bajar el audio de googlevideo (fetch de respaldo,
    // P1.9): la misma pila que el resolver (OkHttp, User-Agent
    // "Mozilla/5.0"), SIN callTimeout: un stream largo no puede
    // tener límite de llamada total. Comparte el pool de conexiones
    // de VERIFY_HTTP (PulsoResolverPlugin.sharedConnectionPool()).
    // No se comparte el cliente entero porque VERIFY_HTTP lleva
    // readTimeout de stream (30 s) y el fetch aquí es por tramo.
    private static final OkHttpClient PROXY_HTTP = new OkHttpClient.Builder()
            .connectionPool(PulsoResolverPlugin.sharedConnectionPool())
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .build();

    private static final int BUFFER_BYTES = 8192;
    // Trozo de la ventana deslizante de cada sesión (64 KB).
    private static final int CHUNK_BYTES = 65536;
    // Ventana deslizante por sesión (P1.10): 2 MiB ≈ ~2 min de audio
    // itag 140 (~128 kbps ≈ 16 KB/s). Es el tramo hacia atrás que se
    // puede servir sin re-fetch; más allá, seek atrás = fetch nuevo
    // (que puede dar 403). NUNCA se guarda el archivo completo: la
    // ventana descarta lo viejo al pasar de 2 MiB.
    private static final long WINDOW_MAX_BYTES = 2L * 1024 * 1024;
    // Máximo de URLs/sesiones registradas (una por canción resuelta):
    // con 8 sobra para la cola; las viejas se descartan solas.
    private static final int MAX_REGISTERED = 8;
    // Si el cliente deja de leer, no dejar el hilo colgado.
    private static final int SOCKET_TIMEOUT_MS = 30000;
    // Sesión sin uso (nadie la sirve ni la pide) durante más de
    // 5 min: se saca del mapa y se cierra su stream. Una sesión en
    // uso nunca se cierra por fuera: el serve en curso la cierra al
    // terminar el tramo (ver tryServe/finally).
    private static final long SESSION_IDLE_CLOSE_MS = 5 * 60 * 1000;

    // token (8 hex) -> URL de googlevideo. LinkedHashMap con
    // removeEldestEntry acotado a MAX_REGISTERED, sincronizado.
    private final Map<String, String> upstreamByToken =
            Collections.synchronizedMap(new LinkedHashMap<String, String>() {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, String> eldest) {
                    return size() > MAX_REGISTERED;
                }
            });

    // token (8 hex) -> sesión de audio con su stream vivo (P1.10).
    // Mapa sincronizado, orden de inserción; la expulsión se hace a
    // mano en putSession (removeEldestEntry no puede cerrar el
    // stream de una sesión en uso sin bloquear). Es estático porque
    // StreamSession es una clase anidada estática y lo consulta en
    // isCurrentSession(); el proxy es singleton, así que el registro
    // es único de todos modos.
    private static final Map<String, StreamSession> sessionsByToken =
            Collections.synchronizedMap(new LinkedHashMap<String, StreamSession>());

    private ServerSocket serverSocket;
    private int port = -1;
    private ExecutorService workers;

    private PulsoAudioProxy() {
    }

    /** Registra una URL de googlevideo y devuelve su URL de proxy
        local (http://127.0.0.1:<puerto>/audio/<token>), o null si el
        servidor no se pudo levantar. Nunca lanza: si el proxy falla,
        quien llama sigue con la URL directa. */
    public synchronized String proxyUrlFor(String upstreamUrl) {
        if (upstreamUrl == null || upstreamUrl.isEmpty()) return null;
        try {
            if (!ensureStarted()) return null;
        } catch (Exception ignored) {
            return null;
        }
        String token = shortHash(upstreamUrl);
        if (token.isEmpty()) return null;
        upstreamByToken.put(token, upstreamUrl);
        return "http://127.0.0.1:" + port + "/audio/" + token;
    }

    /** Registra el stream VIVO que abrió el resolver (P1.10) y
        devuelve su URL de proxy local, o null si el servidor no se
        pudo levantar. El proxy pasa a ser dueño de la respuesta: la
        cierra cuando la sesión termina (reemplazo, limpieza o fin
        del audio). Nunca lanza. Si el token ya tiene una sesión EN
        USO (la canción suena desde ella), se conserva la vieja y se
        cierra el stream nuevo: el proxyUrl es el mismo y el audio
        sigue por la conexión vieja. */
    public synchronized String registerStream(String upstreamUrl, Response stream) {
        if (upstreamUrl == null || upstreamUrl.isEmpty() || stream == null || stream.body() == null) return null;
        try {
            if (!ensureStarted()) return null;
        } catch (Exception ignored) {
            return null;
        }
        String token = shortHash(upstreamUrl);
        if (token.isEmpty()) return null;
        upstreamByToken.put(token, upstreamUrl);
        StreamSession old;
        synchronized (sessionsByToken) {
            old = sessionsByToken.get(token);
        }
        if (old != null && !old.lock.tryLock()) {
            // En uso: conservar la sesión vieja, cerrar el stream nuevo.
            try {
                stream.close();
            } catch (Exception ignored) { /* ya cerrado */ }
            return "http://127.0.0.1:" + port + "/audio/" + token;
        }
        if (old != null) old.lock.unlock();
        StreamSession session = StreamSession.fromResponse(token, upstreamUrl, stream, 0);
        if (session == null) {
            // No debería pasar con Range 0- (el cuerpo empieza en 0):
            // se cierra el stream para no dejar la conexión colgada.
            try {
                stream.close();
            } catch (Exception ignored) { /* ya cerrado */ }
            return null;
        }
        putSession(token, session);
        return "http://127.0.0.1:" + port + "/audio/" + token;
    }

    /** Arranca el servidor (puerto efímero en 127.0.0.1) la primera
        vez. Devuelve false si no se pudo abrir el puerto. */
    private synchronized boolean ensureStarted() {
        if (serverSocket != null && !serverSocket.isClosed()) return true;
        try {
            serverSocket = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
            port = serverSocket.getLocalPort();
            workers = Executors.newCachedThreadPool(r -> {
                Thread t = new Thread(r, "PulsoAudioProxy");
                t.setDaemon(true);
                return t;
            });
            Thread acceptThread = new Thread(this::acceptLoop, "PulsoAudioProxy-accept");
            acceptThread.setDaemon(true);
            acceptThread.start();
            return true;
        } catch (Exception e) {
            closeQuietly();
            return false;
        }
    }

    private void closeQuietly() {
        try {
            if (serverSocket != null) serverSocket.close();
        } catch (Exception ignored) { /* ya cerrado */ }
        serverSocket = null;
        port = -1;
    }

    private void acceptLoop() {
        while (serverSocket != null && !serverSocket.isClosed()) {
            try {
                Socket socket = serverSocket.accept();
                workers.execute(() -> handle(socket));
            } catch (IOException e) {
                // Socket cerrado al parar: el bucle sale solo.
                if (serverSocket == null || serverSocket.isClosed()) return;
            }
        }
    }

    /** Una petición: GET /audio/<token> [+ Range]. */
    private void handle(Socket socket) {
        try {
            socket.setSoTimeout(SOCKET_TIMEOUT_MS);
            BufferedReader in = new BufferedReader(
                    new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
            String requestLine = in.readLine();
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) {
                sendStatus(socket.getOutputStream(), 400, "Bad Request", 0);
                return;
            }
            String method = parts[0];
            String path = parts[1];
            String rangeHeader = null;
            String line;
            while ((line = in.readLine()) != null && !line.isEmpty()) {
                int colon = line.indexOf(':');
                if (colon > 0 && "range".equalsIgnoreCase(line.substring(0, colon).trim())) {
                    rangeHeader = line.substring(colon + 1).trim();
                }
            }
            if (!"GET".equalsIgnoreCase(method)) {
                sendStatus(socket.getOutputStream(), 405, "Method Not Allowed", 0);
                return;
            }
            String token = tokenFromPath(path);
            if (token == null) {
                sendStatus(socket.getOutputStream(), 404, "Not Found", 0);
                return;
            }
            String upstreamUrl = upstreamByToken.get(token);
            if (upstreamUrl == null) {
                sendStatus(socket.getOutputStream(), 404, "Not Found", 0);
                return;
            }
            serve(socket.getOutputStream(), token, upstreamUrl, rangeHeader);
        } catch (Exception ignored) {
            // Cliente desconectado o petición malformada: nada que
            // hacer, el socket se cierra en el finally.
        } finally {
            try {
                socket.close();
            } catch (Exception ignored) { /* ya cerrado */ }
        }
    }

    /** /audio/<token> con token de 8 hex; null si no encaja. */
    private static String tokenFromPath(String path) {
        if (path == null) return null;
        int q = path.indexOf('?');
        if (q >= 0) path = path.substring(0, q);
        if (!path.startsWith("/audio/")) return null;
        String token = path.substring("/audio/".length());
        if (token.length() != 8) return null;
        for (int i = 0; i < token.length(); i++) {
            char c = token.charAt(i);
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return null;
        }
        return token;
    }

    /** Rango pedido por el cliente: bytes=inicio-fin, bytes=inicio-
        o bytes=-sufijo. Devuelve {inicio, fin} con -1 = abierto, o
        null si no hay Range o no se entiende. */
    private static long[] parseRange(String rangeHeader) {
        if (rangeHeader == null) return null;
        String r = rangeHeader.trim();
        if (!r.toLowerCase().startsWith("bytes=")) return null;
        String spec = r.substring("bytes=".length()).trim();
        int dash = spec.indexOf('-');
        if (dash < 0) return null;
        String startPart = spec.substring(0, dash).trim();
        String endPart = spec.substring(dash + 1).trim();
        try {
            if (startPart.isEmpty() && !endPart.isEmpty()) {
                // Sufijo: los últimos N bytes.
                long suffix = Long.parseLong(endPart);
                if (suffix <= 0) return null;
                return new long[]{-2, suffix};
            }
            if (startPart.isEmpty()) return null;
            long start = Long.parseLong(startPart);
            long end = endPart.isEmpty() ? -1 : Long.parseLong(endPart);
            if (start < 0 || (end >= 0 && end < start)) return null;
            return new long[]{start, end};
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    /** Content-Range de googlevideo: "bytes inicio-fin/total" o
        "bytes asterisco/total". Devuelve {inicio, fin, total} con -1 cuando
        no se sabe, o null si no se entiende. */
    private static long[] parseContentRange(String header) {
        if (header == null) return null;
        String h = header.trim();
        if (!h.startsWith("bytes ")) return null;
        String rest = h.substring("bytes ".length()).trim();
        int slash = rest.lastIndexOf('/');
        if (slash < 0) return null;
        long total;
        try {
            total = Long.parseLong(rest.substring(slash + 1).trim());
        } catch (NumberFormatException ignored) {
            return null;
        }
        String rangePart = rest.substring(0, slash).trim();
        if ("*".equals(rangePart)) return new long[]{-1, -1, total};
        int dash = rangePart.indexOf('-');
        if (dash < 0) return null;
        try {
            long start = Long.parseLong(rangePart.substring(0, dash).trim());
            long end = Long.parseLong(rangePart.substring(dash + 1).trim());
            return new long[]{start, end, total};
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    /** Sirve un tramo: desde la sesión viva del token si puede, o
        con un fetch propio a googlevideo (P1.9) si no hay sesión o
        ya no puede servir ese tramo. */
    private void serve(OutputStream out, String token, String upstreamUrl, String rangeHeader) throws IOException {
        long[] range = parseRange(rangeHeader);
        StreamSession session = sessionsByToken.get(token);
        if (session != null) {
            if (session.tryServe(out, range)) return;
            // La sesión ya no puede servir este tramo (bytes fuera
            // de la ventana, stream agotado o fallido): se descarta
            // y se hace fetch como en P1.9.
            removeSession(token, session);
        }
        fetchAndServe(out, token, upstreamUrl, range, rangeHeader);
    }

    /** Fetch propio a googlevideo (P1.9, fallback): cuando no hay
        stream del resolver o la sesión ya no puede servir el tramo
        pedido. El Range se reenvía tal cual (P1.10: ya no se
        reescribe bytes=0- a bytes=0-4095; ese tramo corto era el de
        la verificación, que ahora ES el stream). El código real de
        googlevideo se reenvía (403 -> 403...); 502 solo si no hay
        cuerpo o hay IOException. Si el fetch trae cuerpo (206/200),
        deja una sesión con ese stream vivo: los siguientes tramos
        siguen desde esa conexión mientras sirva. */
    private void fetchAndServe(OutputStream out, String token, String upstreamUrl, long[] range, String rangeHeader) throws IOException {
        Request.Builder req = new Request.Builder()
                .url(upstreamUrl)
                .header("User-Agent", "Mozilla/5.0");
        if (range != null && rangeHeader != null) {
            req.header("Range", rangeHeader.trim());
        }
        Response upstream;
        try {
            upstream = PROXY_HTTP.newCall(req.build()).execute();
        } catch (IOException e) {
            // P1.9 N1: sin conexión a googlevideo (red/timeout):
            // 502 con estado en vez de cerrar el socket sin
            // responder; ExoPlayer lo ve como error y cae al
            // respaldo web.
            sendStatus(out, 502, "Bad Gateway", 0);
            return;
        }
        int code = upstream.code();
        ResponseBody body = upstream.body();
        if (body == null) {
            upstream.close();
            sendStatus(out, 502, "Bad Gateway", 0);
            return;
        }
        if (code != 206 && code != 200) {
            // P1.9 (a): rechazo real de googlevideo (403/5xx) u otro
            // código: se reenvía el código de arriba tal cual, para
            // que la línea «HTTP jugador:» muestre el código real
            // en vez de un 502 genérico.
            sendStatus(out, code, reasonFor(code), 0);
            upstream.close();
            return;
        }
        long requestedStart = range == null ? 0 : (range[0] == -2 ? -1 : range[0]);
        StreamSession fresh = StreamSession.fromResponse(token, upstreamUrl, upstream, requestedStart);
        if (fresh != null) {
            putSession(token, fresh);
            if (fresh.tryServe(out, range)) return; // la sesión es dueña de upstream desde aquí
            // No debería pasar (una sesión fresca sirve su propio
            // tramo): el fetch ya se consumió en el intento; 502
            // para que ExoPlayer reintente con otra petición.
            removeSession(token, fresh);
            sendStatus(out, 502, "Bad Gateway", 0);
            return;
        }
        // Sin sesión (sufijo sin Content-Range: no se sabe en qué
        // byte empieza el cuerpo): se sirve la respuesta directa
        // como en P1.9. O2 (reintento P1.10): try/finally para que
        // si serveDirect lanza a mitad de copia (cliente
        // desconectado) la Response se cierre igual y no quede una
        // conexión colgada.
        try {
            serveDirect(out, upstream, range);
        } finally {
            upstream.close();
        }
    }

    /** Sirve una respuesta de googlevideo directa (sin sesión):
        solo para el rincón sufijo-sin-Content-Range, donde no se
        sabe en qué byte empieza el cuerpo. Igual que P1.9: 206 con
        su Content-Range si lo trae (sin inventarlo), 200 tal cual,
        y el cuerpo en streaming con el buffer de 8 KB. */
    private void serveDirect(OutputStream out, Response upstream, long[] range) throws IOException {
        int code = upstream.code();
        ResponseBody body = upstream.body();
        if (body == null) {
            sendStatus(out, 502, "Bad Gateway", 0);
            return;
        }
        String contentType = upstream.header("Content-Type", "audio/mp4");
        long length = body.contentLength();
        StringBuilder headers = new StringBuilder();
        headers.append("HTTP/1.1 ").append(code == 206 ? "206 Partial Content" : "200 OK").append("\r\n");
        headers.append("Content-Type: ").append(contentType).append("\r\n");
        String contentRange = upstream.header("Content-Range");
        if (code == 206 && contentRange != null) headers.append("Content-Range: ").append(contentRange).append("\r\n");
        if (length >= 0) headers.append("Content-Length: ").append(length).append("\r\n");
        headers.append("Accept-Ranges: bytes\r\n");
        headers.append("Connection: close\r\n");
        headers.append("\r\n");
        out.write(headers.toString().getBytes(StandardCharsets.US_ASCII));
        copy(body.byteStream(), out);
        out.flush();
    }

    /** Guarda una sesión (expulsando las viejas) y cierra las
        sesiones sin uso. Una sesión en uso no se cierra por fuera:
        requestClose solo la saca del mapa y el serve en curso la
        cierra al terminar. */
    private void putSession(String token, StreamSession session) {
        closeIdleSessions();
        synchronized (sessionsByToken) {
            StreamSession old = sessionsByToken.put(token, session);
            if (old != null && old != session) old.requestClose();
            while (sessionsByToken.size() > MAX_REGISTERED) {
                String eldest = sessionsByToken.keySet().iterator().next();
                StreamSession s = sessionsByToken.remove(eldest);
                if (s != null && s != session) s.requestClose();
            }
        }
    }

    private void removeSession(String token, StreamSession session) {
        synchronized (sessionsByToken) {
            if (sessionsByToken.get(token) == session) sessionsByToken.remove(token);
        }
        session.requestClose();
    }

    private boolean isCurrentSession(StreamSession session) {
        synchronized (sessionsByToken) {
            return sessionsByToken.get(session.token) == session;
        }
    }

    /** Saca del mapa (y pide cerrar) las sesiones sin uso durante
        más de SESSION_IDLE_CLOSE_MS. No bloquea: requestClose no
        cierra una sesión en uso, solo la saca del mapa. */
    private void closeIdleSessions() {
        long now = System.currentTimeMillis();
        ArrayList<StreamSession> idle = new ArrayList<>();
        synchronized (sessionsByToken) {
            for (StreamSession s : sessionsByToken.values()) {
                if (now - s.lastUsedMs > SESSION_IDLE_CLOSE_MS) idle.add(s);
            }
            for (StreamSession s : idle) sessionsByToken.remove(s.token);
        }
        for (StreamSession s : idle) s.requestClose();
    }

    /** Una sesión de audio (P1.10): la respuesta VIVA de googlevideo
        (del resolver o de un fetch del proxy) + una ventana
        deslizante de lo ya leído.
        - El cuerpo se lee SOLO desde tryServe, bajo `lock`: un
          cliente a la vez por token (ExoPlayer abre una conexión
          por tramo y cierra la anterior al hacer seek). El lock se
          mantiene durante todo el tramo servido; un segundo serve
          espera a que el primero termine (desconexión del cliente
          o fin del tramo).
        - La ventana guarda lo ya SERVIDO (trozos de 64 KB, máx.
          2 MiB): un seek atrás o adelante dentro de ella se sirve
          sin tocar la red. Los bytes SALTADOS (seek adelante más
          allá de lo leído) no se guardan: un seek atrás sobre ellos
          exige re-fetch.
        - La respuesta es dueña de la sesión: closeUpstream() la
          cierra (y con ella el cuerpo). Nadie más la toca. */
    private static final class StreamSession {
        final String token;
        final String upstreamUrl;
        final ReentrantLock lock = new ReentrantLock();
        Response upstream; // respuesta viva; null tras cerrarla
        InputStream in; // body.byteStream() de upstream
        String contentType = "audio/mp4";
        long total = -1; // del Content-Range (o Content-Length si 200); -1 si no se sabe
        long streamPos; // offset absoluto del próximo byte por leer del stream
        boolean upstreamEof;
        boolean upstreamFailed;
        volatile boolean closed;
        volatile long lastUsedMs;
        final ArrayDeque<Chunk> window = new ArrayDeque<>();
        long windowBytes;

        StreamSession(String token, String upstreamUrl) {
            this.token = token;
            this.upstreamUrl = upstreamUrl;
            this.lastUsedMs = System.currentTimeMillis();
        }

        /** Arma una sesión desde una respuesta viva (206/200).
            requestedStart es el inicio pedido a googlevideo (-1 si
            no se sabe: sufijo). El inicio REAL del cuerpo se saca
            de la respuesta: Content-Range si es 206, 0 si es 200
            (el servidor ignoró el Range y manda el archivo
            completo: el proxy descarta el prefijo al servir).
            null si no se puede determinar dónde empieza el cuerpo
            (sufijo sin Content-Range) o no hay cuerpo. */
        static StreamSession fromResponse(String token, String upstreamUrl, Response response, long requestedStart) {
            ResponseBody body = response.body();
            if (body == null) return null;
            int code = response.code();
            long total = -1;
            long startPos;
            if (code == 200) {
                startPos = 0;
                long cl = body.contentLength();
                total = cl >= 0 ? cl : -1;
            } else {
                long[] cr = parseContentRange(response.header("Content-Range"));
                if (cr != null && cr[0] >= 0) {
                    startPos = cr[0];
                    total = cr[2];
                } else if (requestedStart >= 0) {
                    startPos = requestedStart;
                    total = cr != null ? cr[2] : -1;
                } else {
                    return null;
                }
            }
            StreamSession s = new StreamSession(token, upstreamUrl);
            s.upstream = response;
            s.in = body.byteStream();
            s.contentType = response.header("Content-Type", "audio/mp4");
            s.total = total;
            s.streamPos = startPos;
            return s;
        }

        /** Primer byte guardado en la ventana; si está vacía, el
            próximo byte por leer (no hay nada guardado). */
        private long windowStart() {
            Chunk first = window.peekFirst();
            return first != null ? first.start : streamPos;
        }

        /** ¿Cubre la ventana [start, needEnd) SIN huecos? (B1,
            reintento P1.10). La ventana puede tener trozos NO
            contiguos: skipTo avanza streamPos sin guardar nada, así
            que tras un seek adelante más allá de lo leído quedan
            huecos (p. ej. [0..100000] + [500000..600000]). Se recorre
            la corrida contigua desde start (los trozos están en
            orden creciente de inicio) y solo vale si llega a
            needEnd; un hueco —primer trozo que cubre start no
            existe, o la corrida termina antes— devuelve false.
            needEnd <= start (nada que cubrir de la ventana) vale. */
        private boolean windowCoversContiguously(long start, long needEnd) {
            if (needEnd <= start) return true;
            long expected = start;
            for (Chunk c : window) {
                long chunkEnd = c.start + c.len;
                if (chunkEnd <= expected) continue; // trozo entero antes de lo pedido
                if (c.start > expected) return false; // hueco: faltan [expected, c.start)
                expected = chunkEnd;
                if (expected >= needEnd) return true;
            }
            return false; // la corrida contigua terminó antes de needEnd
        }

        /** Guarda bytes leídos en la ventana (trozos de 64 KB),
            descartando lo viejo al pasar de WINDOW_MAX_BYTES. */
        private void appendToWindow(byte[] buf, int off, int len) {
            int remaining = len;
            int at = off;
            while (remaining > 0) {
                int take = Math.min(remaining, CHUNK_BYTES);
                byte[] data = new byte[take];
                System.arraycopy(buf, at, data, 0, take);
                window.addLast(new Chunk(streamPos + (len - remaining), data, take));
                windowBytes += take;
                at += take;
                remaining -= take;
            }
            while (windowBytes > WINDOW_MAX_BYTES && !window.isEmpty()) {
                Chunk old = window.removeFirst();
                windowBytes -= old.len;
            }
        }

        /** Copia [pos, limit) desde la ventana. Devuelve los bytes
            escritos (0 si pos ya está más allá de lo guardado).
            Se detiene ante un hueco (B1, reintento P1.10): si el
            siguiente trozo empieza después de pos, no se salta a
            él como si fuera contiguo. Con el chequeo previo de
            tryServe esto no debería pasar en el tramo servido; es
            defensa en profundidad para que copyFromWindow nunca
            comprima un hueco por sí sola. */
        private long copyFromWindow(long pos, long limit, OutputStream out) throws IOException {
            long written = 0;
            for (Chunk c : window) {
                long chunkEnd = c.start + c.len;
                if (chunkEnd <= pos) continue;
                if (c.start >= limit) break;
                if (c.start > pos) break; // hueco: no escribir bytes de más adelante como si siguieran
                long from = Math.max(pos, c.start);
                long to = Math.min(chunkEnd, limit);
                int off = (int) (from - c.start);
                int len = (int) (to - from);
                out.write(c.data, off, len);
                written += len;
                pos = to;
                if (pos >= limit) break;
            }
            return written;
        }

        /** Lee y descarta hasta llegar a target (seek hacia
            adelante más allá de lo leído). Los bytes saltados NO
            entran en la ventana. false si EOF o error antes de
            llegar. */
        private boolean skipTo(long target) {
            byte[] buf = new byte[BUFFER_BYTES];
            while (streamPos < target) {
                if (closed || in == null) return false;
                int toRead = (int) Math.min(buf.length, target - streamPos);
                int n;
                try {
                    n = in.read(buf, 0, toRead);
                } catch (IOException e) {
                    upstreamFailed = true;
                    closeUpstream();
                    return false;
                }
                if (n == -1) {
                    upstreamEof = true;
                    return false;
                }
                streamPos += n;
            }
            return true;
        }

        /** Sirve un tramo pedido (Range o completo) desde esta
            sesión: primero de la ventana, luego en vivo del stream.
            Devuelve true si se respondió (aunque sea parcial: el
            cliente reintentará con otra petición), false si esta
            sesión NO puede servir el tramo (hay que hacer fetch).
            Solo escribe headers cuando ya sabe que puede servir:
            si devuelve false, en el socket no se escribió nada.
            B1 (reintento P1.10): antes de los headers se verifica
            que la ventana cubre [start, min(streamPos, limit)) sin
            huecos (ver windowCoversContiguously); con hueco se
            devuelve false y serve() cae al fetch. */
        boolean tryServe(OutputStream out, long[] range) {
            lock.lock();
            try {
                lastUsedMs = System.currentTimeMillis();
                long start;
                long end = -1; // inclusivo; -1 = abierto
                if (range == null) {
                    start = 0;
                } else if (range[0] == -2) {
                    if (total < 0) return false; // sufijo sin total: fetch
                    start = Math.max(0, total - range[1]);
                } else {
                    start = range[0];
                    end = range[1];
                }
                if (end >= 0 && end < start) return false;
                if (total >= 0) {
                    if (start >= total) return false; // más allá del final: el fetch dará 416
                    if (end < 0 || end >= total) end = total - 1;
                }
                if (upstreamFailed) return false;
                if (start < windowStart()) return false; // esos bytes ya se descartaron de la ventana
                if (start >= streamPos && upstreamEof) return false; // no queda nada: fetch
                if (start > streamPos && !skipTo(start)) return false; // EOF/error antes de llegar
                // B1 (reintento P1.10): ANTES DE ESCRIBIR LOS HEADERS,
                // verificar que la ventana cubre [start,
                // min(streamPos, limit)) de forma contigua. Tras un
                // skipTo la ventana tiene huecos (bytes saltados sin
                // guardar) y sin este chequeo copyFromWindow + el
                // bucle en vivo servirían bytes de más adelante como
                // si siguieran a los pedidos, con un cuerpo más corto
                // que el Content-Length prometido. Si hay hueco se
                // devuelve false SIN haber escrito nada y serve()
                // cae a fetchAndServe. El chequeo va después de
                // skipTo porque este mueve streamPos, y antes de los
                // headers porque una vez escritos ya no se puede
                // retroceder al fetch.
                long limit = end >= 0 ? end + 1 : Long.MAX_VALUE; // exclusivo
                if (!windowCoversContiguously(start, Math.min(streamPos, limit))) return false;
                boolean isRange = range != null;
                long length = -1;
                if (isRange) {
                    if (total >= 0) length = (end >= 0 ? end : total - 1) - start + 1;
                    else if (end >= 0) length = end - start + 1;
                } else if (total >= 0) {
                    length = total;
                }
                StringBuilder h = new StringBuilder();
                h.append("HTTP/1.1 ").append(isRange ? "206 Partial Content" : "200 OK").append("\r\n");
                h.append("Content-Type: ").append(contentType).append("\r\n");
                if (isRange && total >= 0) {
                    h.append("Content-Range: bytes ").append(start).append("-")
                            .append(end >= 0 ? end : total - 1).append("/").append(total).append("\r\n");
                }
                if (length >= 0) h.append("Content-Length: ").append(length).append("\r\n");
                h.append("Accept-Ranges: bytes\r\n");
                h.append("Connection: close\r\n");
                h.append("\r\n");
                try {
                    out.write(h.toString().getBytes(StandardCharsets.US_ASCII));
                } catch (IOException e) {
                    return true; // el cliente se fue antes de leer: parcial
                }
                long pos = start;
                try {
                    pos += copyFromWindow(pos, limit, out);
                    byte[] buf = new byte[BUFFER_BYTES];
                    while (pos < limit && !upstreamEof) {
                        if (closed || in == null) {
                            upstreamFailed = true;
                            closeUpstream();
                            return true; // parcial: el cliente reintentará y caerá al fetch
                        }
                        int toRead = (int) Math.min(buf.length, limit - pos);
                        int n;
                        try {
                            n = in.read(buf, 0, toRead);
                        } catch (IOException e) {
                            // Lectura del stream fallida (timeout de
                            // 30 s, red cortada): parcial; el cliente
                            // reintentará y caerá al fetch.
                            upstreamFailed = true;
                            closeUpstream();
                            return true;
                        }
                        if (n == -1) {
                            upstreamEof = true;
                            break;
                        }
                        appendToWindow(buf, 0, n);
                        streamPos += n;
                        lastUsedMs = System.currentTimeMillis();
                        try {
                            out.write(buf, 0, n);
                        } catch (IOException e) {
                            return true; // cliente desconectado (seek/pausa): la sesión sigue
                        }
                        pos += n;
                    }
                    out.flush();
                } catch (IOException e) {
                    return true; // error escribiendo (ventana): parcial
                }
                return true;
            } finally {
                // Si la sesión ya no es la vigente del token (la
                // sacó del mapa un reemplazo o una limpieza), se
                // cierra el stream al terminar este tramo: sin esto
                // la conexión quedaba colgada. Mientras sirve, nadie
                // la cierra por fuera.
                if (!isCurrentSession()) closeUpstream();
                lock.unlock();
            }
        }

        /** ¿Sigue siendo esta la sesión vigente de su token? */
        private boolean isCurrentSession() {
            synchronized (sessionsByToken) {
                return sessionsByToken.get(token) == this;
            }
        }

        /** Pide cerrar la sesión: solo se marca y se cierra si está
            libre. Si está sirviendo, solo sale del mapa (el serve
            en curso la cierra al terminar, ver tryServe/finally) y
            mientras tanto sigue sonando sin cortarse. */
        void requestClose() {
            if (lock.tryLock()) {
                try {
                    closed = true;
                    closeUpstream();
                } finally {
                    lock.unlock();
                }
            }
        }

        private void closeUpstream() {
            if (upstream != null) {
                try {
                    upstream.close();
                } catch (Exception ignored) { /* ya cerrado */ }
                upstream = null;
            }
            in = null;
        }
    }

    /** Un trozo de la ventana: bytes [start, start + len) del audio. */
    private static final class Chunk {
        final long start;
        final byte[] data;
        final int len;

        Chunk(long start, byte[] data, int len) {
            this.start = start;
            this.data = data;
            this.len = len;
        }
    }

    /** Frase de razón HTTP para un código reenviado de googlevideo
        (P1.9 (a)): solo el código viaja al diagnóstico, sin cuerpos
        ni URLs. */
    private static String reasonFor(int code) {
        switch (code) {
            case 400: return "Bad Request";
            case 401: return "Unauthorized";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 416: return "Range Not Satisfiable";
            case 429: return "Too Many Requests";
            case 500: return "Internal Server Error";
            case 502: return "Bad Gateway";
            case 503: return "Service Unavailable";
            default: return "Error";
        }
    }

    /** Copia el stream en tramos de 8 KB (solo memoria, sin disco). */
    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[BUFFER_BYTES];
        int n;
        while ((n = in.read(buffer)) != -1) {
            out.write(buffer, 0, n);
        }
    }

    /** Respuesta mínima sin cuerpo (400/404/405, 502 local, o el
        código reenviado de googlevideo en P1.9 (a)). */
    private static void sendStatus(OutputStream out, int code, String reason, long length) throws IOException {
        String headers = "HTTP/1.1 " + code + " " + reason + "\r\n"
                + "Content-Length: " + length + "\r\n"
                + "Connection: close\r\n"
                + "\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    // P1.6 (solo diagnóstico, mismo cálculo que en los plugins):
    // primeros 8 hex del SHA-256 de una URL.
    private static String shortHash(String value) {
        if (value == null || value.isEmpty()) return "";
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(value.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (int i = 0; i < 4; i++) hex.append(String.format("%02x", digest[i] & 0xFF));
            return hex.toString();
        } catch (Exception ignored) {
            return "";
        }
    }
}

// Proxy local de audio (P1.9, 2026-11-30): servidor HTTP mínimo en
// localhost que re-sirve el audio de googlevideo por la MISMA conexión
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
// servidor baja el audio de googlevideo con el OkHttp del resolver
// y se lo sirve en streaming.
//
// - NO guarda nada en disco: solo un buffer de 8 KB en memoria para
//   el tramo que se sirve. No es una descarga: es un tubo en tiempo
//   real entre googlevideo y ExoPlayer.
// - Soporta el header Range (ExoPlayer adelanta/retrocede): el
//   Range se reenvía tal cual a googlevideo y se devuelve 206 +
//   Content-Range + Content-Length + Content-Type, salvo un Range
//   abierto desde 0 ("bytes=0-"), que se pide como el tramo corto
//   cerrado de la verificación ("bytes=0-4095"). Sin Range, 200
//   con Content-Length y Content-Type.
// - Puerto efímero (ServerSocket con puerto 0, lo elige el SO) en
//   127.0.0.1: sin colisiones con puertos fijos y sin exponer nada
//   fuera del teléfono. Si no se puede abrir, proxyUrlFor() devuelve
//   null y el resolve sigue devolviendo la URL directa como antes:
//   el proxy es un extra, no un requisito.
// - Una URL por token: el token son los primeros 8 hex del SHA-256
//   de la URL de googlevideo (el mismo shortHash de P1.6). Así la
//   siguiente canción puede resolverse mientras la actual aún se
//   sirve: cada token apunta a su propia URL. El mapa guarda las
//   últimas 8 URLs registradas.
// - El servidor vive mientras la app vive (singleton estático): el
//   servicio en primer plano mantiene el proceso en segundo plano.
//   Una petición por conexión (Connection: close): simple y robusto,
//   ExoPlayer/OkHttp lo maneja abriendo otra conexión por tramo.
// - P1.9: el proxy reenvía el código real de googlevideo (403 ->
//   403, 500 -> 500) en vez de colapsar todo a 502, así la línea
//   «HTTP jugador:» muestra el código de arriba; si googlevideo
//   devuelve 200 a una petición con Range (ignora el Range), se
//   sirve el archivo completo como 200 (ExoPlayer descarta el
//   prefijo solo ante un 200 a un Range con inicio > 0); el fetch
//   usa el MISMO pool de conexiones del resolver (el que verificó
//   206) y un Range abierto desde 0 se pide como el tramo corto
//   cerrado de la verificación ("bytes=0-4095"); si execute()
//   lanza IOException, 502 con estado en vez de cerrar sin
//   responder; totalFrom() devuelve -1 sin Content-Range.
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
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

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

    // Cliente para bajar el audio de googlevideo: la misma pila que
    // el resolver (OkHttp, User-Agent "Mozilla/5.0"), SIN callTimeout:
    // un stream largo no puede tener límite de llamada total.
    // P1.9: comparte el pool de conexiones de VERIFY_HTTP
    // (PulsoResolverPlugin.sharedConnectionPool()): el fetch del
    // proxy reutiliza la conexión que verificó 206. No se comparte
    // el cliente entero porque VERIFY_HTTP lleva callTimeout(5 s),
    // que cortaría el stream.
    private static final OkHttpClient PROXY_HTTP = new OkHttpClient.Builder()
            .connectionPool(PulsoResolverPlugin.sharedConnectionPool())
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .build();

    private static final int BUFFER_BYTES = 8192;
    // Máximo de URLs registradas (una por canción resuelta): con 8
    // sobra para la cola; las viejas se descartan solas.
    private static final int MAX_REGISTERED = 8;
    // Si el cliente deja de leer, no dejar el hilo colgado.
    private static final int SOCKET_TIMEOUT_MS = 30000;

    // token (8 hex) -> URL de googlevideo. LinkedHashMap con
    // removeEldestEntry acotado a MAX_REGISTERED, sincronizado.
    private final Map<String, String> upstreamByToken =
            Collections.synchronizedMap(new LinkedHashMap<String, String>() {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, String> eldest) {
                    return size() > MAX_REGISTERED;
                }
            });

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
            serve(socket.getOutputStream(), upstreamUrl, rangeHeader);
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

    /** Baja el tramo de googlevideo y lo sirve al cliente en
        streaming (buffer de 8 KB en memoria, sin disco). */
    private void serve(OutputStream out, String upstreamUrl, String rangeHeader) throws IOException {
        long[] range = parseRange(rangeHeader);
        // P1.9: Range que se manda a googlevideo. Un Range abierto
        // desde 0 ("bytes=0-") se reescribe al mismo tramo corto
        // cerrado de la verificación ("bytes=0-4095"): ese es el
        // fetch que SÍ da 206. ExoPlayer pide el resto con Range
        // desde > 0 y esos se reenvían tal cual (seek intacto).
        // effectiveRange es el tramo pedido a googlevideo (para el
        // Content-Range calculado si falta el de arriba).
        String upstreamRange = null;
        long[] effectiveRange = range;
        if (range != null) {
            if (range[0] == 0 && range[1] == -1) {
                upstreamRange = "bytes=0-4095";
                effectiveRange = new long[]{0, 4095};
            } else {
                upstreamRange = rangeHeader.trim();
            }
        }
        Request.Builder req = new Request.Builder()
                .url(upstreamUrl)
                .header("User-Agent", "Mozilla/5.0");
        if (upstreamRange != null) {
            req.header("Range", upstreamRange);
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
        try (Response upstreamResponse = upstream) {
            int code = upstreamResponse.code();
            ResponseBody body = upstreamResponse.body();
            if (body == null) {
                sendStatus(out, 502, "Bad Gateway", 0);
                return;
            }
            String contentType = upstreamResponse.header("Content-Type", "audio/mp4");
            long length = body.contentLength();
            if (code == 206) {
                String contentRange = upstreamResponse.header("Content-Range");
                if (contentRange == null && effectiveRange != null) {
                    contentRange = computedContentRange(effectiveRange, totalFrom(upstreamResponse));
                }
                StringBuilder headers = new StringBuilder();
                headers.append("HTTP/1.1 206 Partial Content\r\n");
                headers.append("Content-Type: ").append(contentType).append("\r\n");
                if (contentRange != null) headers.append("Content-Range: ").append(contentRange).append("\r\n");
                if (length >= 0) headers.append("Content-Length: ").append(length).append("\r\n");
                headers.append("Accept-Ranges: bytes\r\n");
                headers.append("Connection: close\r\n");
                headers.append("\r\n");
                out.write(headers.toString().getBytes(StandardCharsets.US_ASCII));
                copy(body.byteStream(), out);
            } else if (code == 200) {
                // P1.9 (b): googlevideo ignoró el Range y mandó el
                // archivo completo: se sirve tal cual como 200 con
                // su Content-Length completo, no 502.
                // ADVERTENCIA (O1, reintento P1.9): la afirmación de
                // que OkHttpDataSource de Media3 1.5.1 ante un 200 a
                // un Range con inicio > 0 descarta el prefijo solo
                // (bytesToSkip = position) NO se pudo verificar
                // contra el fuente de Media3 1.5.1 en esta sesión:
                // sin jar/fuente local, el raw de GitHub devolvió
                // 404 y la API de GitHub 403; la referencia de la
                // API (developer.android.com) no incluye la
                // implementación. El comportamiento se deja como
                // está (servir el 200 completo) y el seek con 200
                // DEBE probarse en dispositivo antes de darlo por
                // bueno. Si se verifica, citar aquí archivo y
                // línea exactos de OkHttpDataSource.java (1.5.1).
                StringBuilder headers = new StringBuilder();
                headers.append("HTTP/1.1 200 OK\r\n");
                headers.append("Content-Type: ").append(contentType).append("\r\n");
                if (length >= 0) headers.append("Content-Length: ").append(length).append("\r\n");
                headers.append("Accept-Ranges: bytes\r\n");
                headers.append("Connection: close\r\n");
                headers.append("\r\n");
                out.write(headers.toString().getBytes(StandardCharsets.US_ASCII));
                copy(body.byteStream(), out);
            } else {
                // P1.9 (a): rechazo real de googlevideo (403/5xx)
                // u otro código: se reenvía el código de arriba
                // tal cual, para que la línea «HTTP jugador:»
                // muestre el código real en vez de un 502 genérico.
                // El 502 solo queda para cuerpo nulo o IOException
                // (sin respuesta de arriba).
                sendStatus(out, code, reasonFor(code), 0);
                return;
            }
            out.flush();
        }
    }

    /** Content-Range calculado ("bytes inicio-fin/total") cuando
        googlevideo devuelve 206 sin ese header. null si no se sabe
        el total (entonces se sirve el 206 sin Content-Range). */
    private static String computedContentRange(long[] range, long total) {
        if (total < 0) return null;
        long start;
        long end;
        if (range[0] == -2) {
            // Sufijo: los últimos N bytes.
            start = Math.max(0, total - range[1]);
            end = total - 1;
        } else {
            start = range[0];
            end = range[1] >= 0 ? Math.min(range[1], total - 1) : total - 1;
        }
        if (start > end) return null;
        return "bytes " + start + "-" + end + "/" + total;
    }

    /** Longitud total del audio: del Content-Range (bytes a-b/total).
        -1 si no se sabe: sin Content-Range NO se usa el
        Content-Length parcial como total (P1.9 N2: el total de un
        206 es el del Content-Range, no la longitud del tramo).
        Entonces se sirve el 206 sin Content-Range. */
    private static long totalFrom(Response upstream) {
        String contentRange = upstream.header("Content-Range");
        if (contentRange != null) {
            int slash = contentRange.lastIndexOf('/');
            if (slash >= 0) {
                try {
                    return Long.parseLong(contentRange.substring(slash + 1).trim());
                } catch (NumberFormatException ignored) { /* sigue */ }
            }
        }
        return -1;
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

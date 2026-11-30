// P1: primero se intenta resolver en el propio teléfono (plugin
// nativo PulsoResolver, IP residencial); si falla o no está
// disponible, se cae al VPS exactamente como antes.
import { getLastNativeResolveDiag, resolveNativeVideo } from './youtubeResolverNative'

// Extractor de YouTube (servicio en el VPS del usuario):
// resuelve la URL directa de audio de un video o la lista de videos
// de una playlist, para que la app la pase a su <audio> y suene en
// segundo plano con el servicio en primer plano. Solo resuelve: el
// teléfono baja el audio directo de googlevideo, sin descargas ni
// proxy. Si el servidor no responde, pide clave y no hay, o devuelve
// error, se lanza un ExtractorError con su tipo para que el
// reproductor lo diagnostique en palabras simples y lo reintente
// (ver MusicPlayer). Ya NO hay video incrustado de respaldo: el embed
// se quitó por completo.
export interface ExtractorTrack {
  id: string
  title: string
  author?: string
  durationSec?: number
  thumbnail?: string
}

export interface ResolvedAudio {
  url: string
  title: string
  author?: string
  durationSec?: number
  thumbnail?: string
  /** URL del proxy local (P1.8) para el reproductor nativo, si el
   *  resolver del teléfono la devolvió. Ausente en el camino VPS
   *  (ahí no hay proxy) o si el proxy no se pudo levantar: entonces
   *  el reproductor usa `url` como antes. */
  proxyUrl?: string
}

/** Por qué falló una llamada al extractor (para el diagnóstico). */
export type ExtractorErrorKind =
  | 'offline' // sin red (el fetch ni salió)
  | 'server' // el servidor no responde o devuelve 5xx sin ser bloqueo
  | 'blocked' // YouTube bloqueó el video (502 "Sign in to confirm…")
  | 'key' // 401: clave no válida
  | 'resolve' // el video no se pudo resolver (sin URL, lista vacía…)
  | 'network' // error de red / timeout (se clasifica en MusicPlayer)

export class ExtractorError extends Error {
  kind: ExtractorErrorKind
  status?: number
  code: string
  constructor(kind: ExtractorErrorKind, message: string, status?: number, code?: string) {
    super(message)
    this.name = 'ExtractorError'
    this.kind = kind
    this.status = status
    this.code = code ?? (status !== undefined ? `extractor ${status}` : 'error')
  }
}

/** Por qué camino se resolvió el último video (P1.1, solo
 *  diagnóstico: no cambia cómo suena nada). */
export interface ResolvePathDiag {
  via: 'nativo' | 'vps' | 'ninguno'
  /** Qué devolvió el VPS cuando se cayó a él: 'ok', el código HTTP
   *  ('401', '502', '500'…), 'sin-respuesta' (red/timeout) o
   *  'sin-url' (respondió sin URL de audio). */
  vpsResultado?: 'ok' | '401' | '502' | 'sin-respuesta' | 'sin-url' | string
}

let lastResolvePathDiag: ResolvePathDiag = { via: 'ninguno' }

/** Último camino de resolución (copia). */
export function getLastResolvePathDiag(): ResolvePathDiag {
  return { ...lastResolvePathDiag }
}

/** Limpia el camino de resolución (al iniciar un intento nuevo). */
export function clearResolvePathDiag(): void {
  lastResolvePathDiag = { via: 'ninguno' }
}

/** Registrar el camino sin romper nunca la resolución. */
function recordPathDiag(diag: ResolvePathDiag): void {
  try {
    lastResolvePathDiag = diag
  } catch {
    // Registrar no puede tumbar que suene la música.
  }
}

function vpsResultFromError(err: unknown): string {
  if (err instanceof ExtractorError) {
    if (err.status !== undefined) return String(err.status)
    if (err.kind === 'network') return 'sin-respuesta'
    return err.kind
  }
  return 'sin-respuesta'
}

/** Una línea en palabras simples con lo que hizo el resolver del
 *  teléfono y, si cayó al VPS, qué devolvió este. Para la caja de
 *  diagnóstico del reproductor. */
export function formatResolveDiagLine(): string {
  const n = getLastNativeResolveDiag()
  const p = getLastResolvePathDiag()
  let phone: string
  switch (n.resultado) {
    case 'ok': {
      const secs = typeof n.ms === 'number' ? ` · ${(n.ms / 1000).toFixed(1)} s` : ''
      const itag = typeof n.itag === 'number' ? ` · itag ${n.itag}` : ''
      // P1.4: sufijo de verificación de la URL (código HTTP real o
      // 'sin conexión'); la URL completa nunca aparece en UI.
      const check = n.urlCheck
        ? ` · URL ${n.urlCheck === 'sin-conexion' ? 'sin conexión' : n.urlCheck}`
        : ''
      // P1.6: hash corto de la URL resuelta, para compararlo con el
      // hash de la URL que pidió el reproductor.
      const hash = n.urlHash ? ` · hash ${n.urlHash}` : ''
      // P1.7: familia de la IP que vio YouTube al resolver (la URL
      // de googlevideo va ligada a esa IP); solo la familia, nunca
      // el valor de la IP.
      const ip = n.ipFamily ? ` · ip ${n.ipFamily}` : ''
      // P1.8: el audio pasa por el proxy local (la conexión del
      // resolver) en vez de directo a googlevideo.
      // P1.10: «stream único» = el audio sale del stream vivo que
      // abrió el resolver (misma conexión que verificó 206), sin
      // fetch del proxy; «proxy local» = el proxy hace su propio
      // fetch (P1.9, stream no disponible).
      const proxy = n.singleStream ? ' · stream único' : n.proxy ? ' · proxy local' : ''
      phone = `Teléfono: ${n.cliente ?? 'ok'}${secs}${itag}${check}${hash}${ip}${proxy}`
      break
    }
    case 'rechazado': {
      const why = n.codigoError ?? (n.mensajeError ? n.mensajeError.slice(0, 80) : undefined) ?? 'error'
      phone = `Teléfono: falló (${why})`
      break
    }
    case 'timeout-40s':
      phone = 'Teléfono: sin respuesta en 40 s'
      break
    case 'sin-url':
      phone = 'Teléfono: sin URL de audio'
      break
    case 'no-nativo':
    default:
      phone = 'Teléfono: no disponible'
      break
  }
  if (p.via === 'vps' && p.vpsResultado) {
    const vps = p.vpsResultado === 'sin-respuesta' ? 'sin respuesta' : p.vpsResultado
    return `${phone} · VPS: ${vps}`
  }
  return phone
}

// Dirección pública del extractor; se puede cambiar por build con
// VITE_EXTRACTOR_URL. La clave viaja como cabecera x-pulso-key solo
// si el build la trae (VITE_EXTRACTOR_KEY).
export const EXTRACTOR_URL =
  import.meta.env.VITE_EXTRACTOR_URL || 'https://extractor.mercaislamx.com'
const EXTRACTOR_KEY = import.meta.env.VITE_EXTRACTOR_KEY || ''

/** Miniatura oficial de YouTube para un video (siempre existe). */
export function ytThumbnail(id: string): string {
  return `https://i.ytimg.com/vi/${id}/mqdefault.jpg`
}

async function fetchExtractor(path: string): Promise<unknown> {
  const headers: Record<string, string> = {}
  if (EXTRACTOR_KEY) headers['x-pulso-key'] = EXTRACTOR_KEY
  let res: Response
  try {
    res = await fetch(`${EXTRACTOR_URL}${path}`, {
      headers,
      signal: AbortSignal.timeout(15000),
    })
  } catch (err) {
    // Sin red o timeout: el reproductor distingue sin internet
    // (navigator.onLine) de servidor sin respuesta.
    throw new ExtractorError('network', 'extractor sin respuesta', undefined, err instanceof Error && err.name === 'AbortError' ? 'timeout' : 'red')
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    if (res.status === 401) throw new ExtractorError('key', 'extractor 401', 401)
    if (res.status === 502 && /sign in to confirm|not a bot/i.test(body)) {
      throw new ExtractorError('blocked', 'extractor 502: YouTube bloqueó el video', 502)
    }
    if (res.status >= 500) throw new ExtractorError('server', `extractor ${res.status}`, res.status)
    throw new ExtractorError('resolve', `extractor ${res.status}`, res.status)
  }
  return res.json() as Promise<unknown>
}

/** ¿Responde el servidor del extractor? (diagnóstico: /health). */
export async function checkExtractorHealth(): Promise<boolean> {
  try {
    const res = await fetch(`${EXTRACTOR_URL}/health`, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) return false
    const data = (await res.json()) as { ok?: unknown }
    return data.ok === true
  } catch {
    return false
  }
}

/** Resuelve un video a su URL directa de audio. */
export async function resolveVideo(id: string): Promise<ResolvedAudio> {
  recordPathDiag({ via: 'ninguno' })
  try {
    const native = await resolveNativeVideo(id)
    if (native) {
      recordPathDiag({ via: 'nativo' })
      return {
        url: native.url,
        // P1.8: el proxy local es para ExoPlayer; la URL de
        // googlevideo queda en `url` para el <audio> web y el
        // diagnóstico.
        proxyUrl: native.proxyUrl,
        title: native.title || 'Video de YouTube',
        author: native.author,
        // durationSec 0 (lengthSeconds ausente o no numérico en el
        // plugin) no es una duración real: se pasa como undefined para
        // no pisar la duración conocida de la playlist en MusicPlayer.
        durationSec:
          typeof native.durationSec === 'number' && native.durationSec > 0
            ? native.durationSec
            : undefined,
        thumbnail: native.thumbnail || ytThumbnail(id),
      }
    }
  } catch {
    // El resolver del teléfono falló: se intenta el VPS como antes.
  }
  let data: {
    url?: string
    title?: string
    author?: string
    duration?: number
  }
  try {
    data = (await fetchExtractor(`/resolve?id=${encodeURIComponent(id)}`)) as {
      url?: string
      title?: string
      author?: string
      duration?: number
    }
  } catch (err) {
    recordPathDiag({ via: 'vps', vpsResultado: vpsResultFromError(err) })
    throw err
  }
  if (!data.url) {
    recordPathDiag({ via: 'vps', vpsResultado: 'sin-url' })
    throw new ExtractorError('resolve', 'extractor sin URL de audio')
  }
  recordPathDiag({ via: 'vps', vpsResultado: 'ok' })
  return {
    url: data.url,
    title: data.title || 'Video de YouTube',
    author: data.author,
    durationSec: typeof data.duration === 'number' ? data.duration : undefined,
    thumbnail: ytThumbnail(id),
  }
}

/** Lista los videos de una playlist (máx. 100, primera página). */
export async function listPlaylist(id: string): Promise<ExtractorTrack[]> {
  const data = (await fetchExtractor(`/playlist?id=${encodeURIComponent(id)}`)) as {
    videos?: { id: string; title?: string; author?: string; duration?: number }[]
  }
  if (!Array.isArray(data.videos)) throw new ExtractorError('resolve', 'extractor sin lista de videos')
  return data.videos
    .filter((v) => v.id)
    .map((v) => ({
      id: v.id,
      title: v.title || 'Video de YouTube',
      author: v.author,
      durationSec: typeof v.duration === 'number' ? v.duration : undefined,
      thumbnail: ytThumbnail(v.id),
    }))
}

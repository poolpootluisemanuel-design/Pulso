// Resolver de YouTube en el teléfono (P1): puente TS del plugin
// nativo PulsoResolver (android/app/src/main/java/com/pulso/app/
// PulsoResolverPlugin.java). El plugin pide la URL directa de audio
// a YouTube con la IP del teléfono (escalera iOS → ANDROID → WEB →
// VISIONOS, sin PO token ni descifrador por ahora). En web no existe:
// devuelve null sin hacer nada y quien llama cae al VPS.
// La URL resuelta se usa al momento de sonar y NO se cachea
// (las URLs de googlevideo caducan).
import { registerPlugin } from '@capacitor/core'
import { isAndroid, isNative } from './native'

export interface NativeResolvedAudio {
  url: string
  title: string
  author?: string
  durationSec?: number
  thumbnail?: string
  /** Cliente Innertube que resolvió ('iOS' | 'ANDROID' | 'WEB' | 'VISIONOS'). */
  client: string
  itag: number
  mimeType: string
  /** Bitrate en bps, tal como lo devuelve YouTube. */
  bitrate: number
  /** Estado de la verificación Range GET de la URL (P1.4): código
   *  HTTP ('206', '403', ...) o 'sin-conexion' si falló la red. */
  urlCheck?: string
  /** Primeros 8 hex del SHA-256 de la URL resuelta (P1.6): para
   *  compararla con la URL que pidió el reproductor, sin mostrar
   *  nunca la URL completa. */
  urlHash?: string
  /** Familia de la IP del parámetro "ip" de la URL resuelta
   *  (P1.7): la IP que vio YouTube al resolver. Solo la familia,
   *  nunca el valor de la IP. */
  ipFamily?: 'v4' | 'v6'
  /** URL del proxy local (P1.8): http://127.0.0.1:<puerto>/audio/<token>
   *  para que ExoPlayer baje el audio por la conexión del resolver.
   *  Ausente si el proxy no se pudo levantar (plugin viejo o puerto
   *  no disponible): entonces se usa `url` como antes. */
  proxyUrl?: string
  /** true si el audio va por el stream único que abrió el resolver
   *  (P1.10): la misma conexión que verificó 206, sin fetch del
   *  proxy. Ausente o false = fetch del proxy (P1.9) o URL directa. */
  singleStream?: boolean
}

interface PulsoResolverPlugin {
  resolve(options: { videoId: string }): Promise<NativeResolvedAudio>
}

const PulsoResolver = registerPlugin<PulsoResolverPlugin>('PulsoResolver')

/** Resultado del último intento de resolver en el teléfono (P1.1,
 *  solo diagnóstico: no cambia cómo suena nada). */
export type NativeResolveResult = 'ok' | 'rechazado' | 'timeout-40s' | 'no-nativo' | 'sin-url'

export interface NativeResolveDiag {
  /** true si el plugin llegó a llamarse (false = no hay app nativa). */
  llamado: boolean
  resultado: NativeResolveResult
  cliente?: string
  itag?: number
  /** Estado de la verificación Range GET de la URL (P1.4). */
  urlCheck?: string
  /** Hash corto de la URL resuelta (P1.6). */
  urlHash?: string
  /** Familia de la IP del parámetro "ip" de la URL resuelta (P1.7). */
  ipFamily?: 'v4' | 'v6'
  /** true si el resolver devolvió URL de proxy local (P1.8). */
  proxy?: boolean
  /** true si el audio va por el stream único del resolver (P1.10):
   *  la misma conexión que verificó 206, sin fetch del proxy. */
  singleStream?: boolean
  /** Milisegundos que tardó el intento (hasta el resultado o el fallo). */
  ms?: number
  codigoError?: string
  mensajeError?: string
}

let lastNativeResolveDiag: NativeResolveDiag = { llamado: false, resultado: 'no-nativo' }

/** Último diagnóstico del resolver del teléfono (copia). */
export function getLastNativeResolveDiag(): NativeResolveDiag {
  return { ...lastNativeResolveDiag }
}

/** Limpia el diagnóstico (al iniciar un intento nuevo). */
export function clearNativeResolveDiag(): void {
  lastNativeResolveDiag = { llamado: false, resultado: 'no-nativo' }
}

/** Registrar el diagnóstico sin romper nunca la resolución. */
function recordNativeDiag(diag: NativeResolveDiag): void {
  try {
    lastNativeResolveDiag = diag
  } catch {
    // Registrar no puede tumbar que suene la música.
  }
}

/** Marca de la carrera a 40 s: distingue un cuelgue del plugin de
 *  un rechazo o de una respuesta sin URL. */
const NATIVE_TIMEOUT = { timeout: true } as const

/** true solo dentro de la app nativa de Android (en web, false). */
export function nativeResolverSupported(): boolean {
  return isNative() && isAndroid()
}

/**
 * Resuelve un video en el teléfono. Devuelve null si el plugin no
 * está disponible o si ningún cliente devolvió URL directa (en ese
 * caso quien llama cae al extractor del VPS). Nunca lanza.
 */
export async function resolveNativeVideo(videoId: string): Promise<NativeResolvedAudio | null> {
  if (!nativeResolverSupported()) {
    recordNativeDiag({ llamado: false, resultado: 'no-nativo' })
    return null
  }
  const started = Date.now()
  try {
    // Peor caso nativo ~73 s (reintento P1.10, O1): el corte a los
    // 28 s solo impide arrancar otro cliente; el último arrancado
    // puede correr su postPlayer (HTTP, callTimeout 10 s) y luego su
    // apertura de stream sin callTimeout (connect 5 s + read 30 s).
    // La carrera a 40 s NO lo cubre: lo corta y cae al extractor del
    // VPS sin dejar la cola esperando ante un cuelgue inesperado.
    const result = await Promise.race([
      PulsoResolver.resolve({ videoId }),
      new Promise<typeof NATIVE_TIMEOUT>((resolve) => setTimeout(() => resolve(NATIVE_TIMEOUT), 40000)),
    ])
    const ms = Date.now() - started
    if (typeof result === 'object' && result !== null && 'timeout' in result) {
      recordNativeDiag({ llamado: true, resultado: 'timeout-40s', ms })
      return null
    }
    if (!result || !result.url) {
      recordNativeDiag({ llamado: true, resultado: 'sin-url', ms })
      return null
    }
    recordNativeDiag({ llamado: true, resultado: 'ok', cliente: result.client, itag: result.itag, urlCheck: result.urlCheck, urlHash: result.urlHash, ipFamily: result.ipFamily, proxy: !!result.proxyUrl, singleStream: !!result.singleStream, ms })
    return result
  } catch (err) {
    const ms = Date.now() - started
    const code = (err as { code?: unknown } | null)?.code
    const message = err instanceof Error ? err.message : String(err)
    recordNativeDiag({
      llamado: true,
      resultado: 'rechazado',
      ms,
      codigoError: typeof code === 'string' && code ? code : undefined,
      mensajeError: message ? message.slice(0, 120) : undefined,
    })
    return null
  }
}

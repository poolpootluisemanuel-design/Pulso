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
}

interface PulsoResolverPlugin {
  resolve(options: { videoId: string }): Promise<NativeResolvedAudio>
}

const PulsoResolver = registerPlugin<PulsoResolverPlugin>('PulsoResolver')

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
  if (!nativeResolverSupported()) return null
  try {
    // Peor caso nativo ~38 s (presupuesto 30 s, corte a los 28 s, y
    // un cliente arrancado a los ~28 s puede correr sus 10 s de
    // callTimeout); la carrera a 40 s lo cubre con margen sin dejar
    // la cola esperando ante un cuelgue inesperado.
    const result = await Promise.race([
      PulsoResolver.resolve({ videoId }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 40000)),
    ])
    if (!result || !result.url) return null
    return result
  } catch {
    return null
  }
}

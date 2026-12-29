// Precarga ligera de Mapbox al abrir PULSO (arreglo 2026-12-28).
// Solo calienta la caché HTTP con el estilo, el sprite, un rango de
// glifos y los TileJSON de las fuentes. NO descarga tiles: la cuota
// Mapbox se cobra por tile vectorial y precargar calles de una zona
// que quizá no se abra sería gasto sin beneficio. Cuando Luis entra
// a Entrenar/Sesiones, MapLibre reutiliza esas respuestas cacheadas
// y la cadena estilo → sprite/glifos → TileJSON → tiles es más corta.
// Nunca se registra la URL completa: lleva el token de build.
import { mapboxTransformRequest, sportStyleIsMapbox, sportStyleUrl } from './mapStyle'

const warmedThemes = new Set<string>()
let warming: Promise<void> | null = null

interface StyleJson {
  sprite?: unknown
  glyphs?: unknown
  sources?: Record<string, { url?: unknown }>
}

function transformed(url: string, resourceType: string): string {
  try {
    const out = mapboxTransformRequest(url, resourceType as never) as { url?: string } | undefined
    return out?.url || url
  } catch {
    return url
  }
}

async function warm(url: string): Promise<Response | null> {
  try {
    const res = await fetch(url, {
      credentials: 'omit',
      cache: 'default',
      // Prioridad baja donde el WebView la soporte: la precarga no
      // debe competir con datos, GPS ni música.
      priority: 'low',
    } as RequestInit)
    // Consumir el cuerpo para que la respuesta quede en caché HTTP.
    await res.arrayBuffer().catch(() => undefined)
    return res.ok ? res : null
  } catch {
    return null
  }
}

async function warmJson(url: string): Promise<StyleJson | null> {
  try {
    const res = await fetch(url, {
      credentials: 'omit',
      cache: 'default',
      priority: 'low',
    } as RequestInit)
    if (!res.ok) return null
    return (await res.json()) as StyleJson
  } catch {
    return null
  }
}

/** Calienta el estilo deportivo del tema actual una sola vez por
 *  sesión y tema. Sin token Mapbox no hace nada (Liberty ya es el
 *  fondo y no necesita esta cadena). Con ahorro de datos o red 2G
 *  tampoco: precargar no vale competir con lo que Luis sí pidió. */
export function preloadMapboxStyle(dark: boolean): Promise<void> {
  if (!sportStyleIsMapbox() || !navigator.onLine) return Promise.resolve()
  const conn = (navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string }
  }).connection
  if (conn?.saveData || conn?.effectiveType === 'slow-2g' || conn?.effectiveType === '2g') {
    return Promise.resolve()
  }
  const key = dark ? 'dark' : 'light'
  if (warmedThemes.has(key)) return Promise.resolve()
  if (warming) return warming
  warmedThemes.add(key)
  warming = (async () => {
    const style = await warmJson(sportStyleUrl(dark))
    if (!style) return
    const urls: string[] = []
    if (typeof style.sprite === 'string') {
      const scale = window.devicePixelRatio > 1 ? '@2x' : ''
      urls.push(transformed(`${style.sprite}${scale}.json`, 'SpriteJSON'))
      urls.push(transformed(`${style.sprite}${scale}.png`, 'SpriteImage'))
    }
    if (typeof style.glyphs === 'string') {
      const glyph = style.glyphs
        .replace('{fontstack}', encodeURIComponent('Open Sans Regular,Arial Unicode MS Regular'))
        .replace('{range}', '0-255')
      urls.push(transformed(glyph, 'Glyphs'))
    }
    for (const source of Object.values(style.sources || {})) {
      if (typeof source.url === 'string') urls.push(transformed(source.url, 'Source'))
    }
    // Secuencial y sin tiles: unas pocas respuestas chicas en idle.
    for (const url of [...new Set(urls)]) {
      if (!navigator.onLine) break
      await warm(url)
    }
  })().finally(() => {
    warming = null
  })
  return warming
}

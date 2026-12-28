// Música para entrenar: SOLO la música local del teléfono.
// - Luis decidió parar YouTube (2026-11-30): no hay presets de
//   YouTube, ni links, ni resolución de videos, ni diagnóstico.
//   Todo lo de YouTube se quitó de este archivo y los módulos
//   de YouTube se borraron.
// - La música local ya funciona por ExoPlayer + servicio en primer
//   plano + MediaSession. En la app NATIVA de Android (plugin
//   DeviceMusic, src/lib/deviceMusic.ts) la lista del teléfono se
//   lee con MediaStore (permiso "Música y audio") y suena directo,
//   sin copiar ni subir nada. En web sigue el <input type=file> de
//   siempre y la lista no persiste al cerrar.
// - La lista vieja de YouTube (localStorage 'pulso_yt_queue') se
//   borra al abrir: esas canciones no se muestran ni se intentan
//   sonar. La lista guardada que se carga es solo la de canciones
//   del teléfono (URIs content:// de MediaStore).
// - Este componente vive MONTADO EN App.tsx, fuera de las pestañas:
//   nunca se oculta con display:none. Por defecto es una MINI-BARRA
//   fija y pequeña en todas las pestañas (también en Entrenar); solo
//   se expande a una hoja CASI A PANTALLA COMPLETA (~92vh, estilo
//   app nativa: portada grande, controles grandes, se recoge con ⌄
//   o arrastrando el tirador) cuando Luis la abre, y se recoge sola
//   al cambiar de pestaña. El audio sigue sonando al recogerla.
// - Segundo plano (app nativa): mientras suena, el reproductor nativo
//   mantiene un servicio en primer plano ("PULSO · Sonando") para que
//   el audio siga al salir de la app o con la pantalla apagada. En web
//   no hay servicio: el navegador pausa el audio al bloquear la pantalla.
import { useEffect, useRef, useState, type TouchEvent as ReactTouchEvent } from 'react'
import {
  clearCachedDeviceSongs,
  deviceMusicSupported,
  deviceSongUrl,
  formatDuration,
  hasDeviceMusicPermission,
  listDeviceSongs,
  loadCachedDeviceSongs,
  saveCachedDeviceSongs,
  type DeviceSong,
} from '../lib/deviceMusic'
import { PulsoBtn, inputCls } from './ui'
import { IconArrowDown, IconArrowUp, IconChevronDown, IconChevronRight, IconChevronUp, IconPause, IconPlay, IconSkipBack, IconSkipForward, IconX } from './icons'
import { startAudioService, stopAudioService, updateMedia, addMediaControlListener, audioServiceSupported, playNativeUrl, pauseNative, seekNative, getNativePosition, addPlayerEventListener } from '../lib/audioService'
import type { MediaControlAction, PlayerEventType } from '../lib/audioService'

// Clave vieja de la cola de YouTube: se borra al abrir para que
// ninguna canción de YouTube guardada se muestre ni se intente sonar.
const LEGACY_YT_QUEUE_KEY = 'pulso_yt_queue'

interface LocalTrack { name: string; url: string; durationMs?: number; nativeUri?: string }

type WakeLockSentinel = { release: () => Promise<void> | void }

async function requestWakeLock(): Promise<WakeLockSentinel | null> {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request: (t: string) => Promise<WakeLockSentinel> } }
    if (!nav.wakeLock) return null
    return await nav.wakeLock.request('screen')
  } catch {
    return null
  }
}

function cleanTrackName(name: string): string {
  return name.replace(/\.(mp3|m4a|wav|ogg|flac|aac)$/i, '').replace(/[_-]+/g, ' ').trim() || name
}

/** Segundos a "m:ss" para la barrita de minutos. */
function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00'
  const s = Math.floor(sec)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Barrita de minutos: actual / total, tocable para adelantar.
 *  `large` es la del reproductor expandido estilo app: barra más
 *  gruesa y tiempos más grandes. */
function SeekBar({ current, total, onSeek, dark, large }: { current: number; total: number; onSeek: (frac: number) => void; dark?: boolean; large?: boolean }) {
  const pct = total > 0 ? Math.min(100, (current / total) * 100) : 0
  return (
    <div className="w-full min-w-0 max-w-full overflow-hidden">
      <div
        className={`${large ? 'h-2.5' : 'h-1.5'} w-full cursor-pointer rounded-full ${dark ? 'bg-white/20' : 'bg-base-300'}`}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onSeek(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))) }}
        role="slider"
        aria-label="Adelantar en la canción"
        aria-valuenow={Math.floor(current)}
        aria-valuemax={Math.floor(total)}
      >
        <div className="h-full rounded-full bg-pulso" style={{ width: `${pct}%` }} />
      </div>
      <div className={`mt-0.5 flex justify-between ${large ? 'text-sm' : 'text-[11px] max-[359px]:hidden'} ${dark ? 'text-white/60' : 'text-base-content/70'}`}>
        <span>{fmtTime(current)}</span>
        <span>{fmtTime(total)}</span>
      </div>
    </div>
  )
}

export interface MusicStatus { playing: boolean; title: string; source: 'local' }

export default function MusicPlayer({ profileId, compact, expanded, onExpandedChange, onPlayingChange, onHide }: {
  profileId: string
  compact?: boolean
  // Controlado desde App: la música empieza recogida en mini-barra en
  // todas las pestañas; la ▲ abre siempre la hoja expandida, en
  // cualquier pestaña (nunca navega a Entrenar).
  expanded?: boolean
  onExpandedChange?: (v: boolean) => void
  onPlayingChange?: (m: MusicStatus) => void
  // Esconde solo la mini-barra en la esquina (App deja la flechita);
  // este componente sigue montado y la música no se corta.
  onHide?: () => void
}) {
  const [keepScreenOn, setKeepScreenOn] = useState(true)
  const wakeLockRef = useRef<WakeLockSentinel | null>(null)

  // Hoja estilo app: entra deslizando desde abajo; el tirador permite
  // recogerla arrastrando, pero el botón ⌄ es el camino principal y
  // debe funcionar siempre.
  const [sheetIn, setSheetIn] = useState(false)
  const [dragY, setDragY] = useState(0)
  const [dragging, setDragging] = useState(false)
  const dragStartYRef = useRef(0)
  const dragYRef = useRef(0)
  // Contenedor con scroll de la hoja (la raíz del componente cuando
  // está expandida): al abrirla se lleva arriba, para que el tirador
  // y el encabezado sean lo primero que se ve.
  const sheetRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!expanded) { setSheetIn(false); setDragY(0); dragYRef.current = 0; setDragging(false); return }
    if (sheetRef.current) sheetRef.current.scrollTop = 0
    const raf = requestAnimationFrame(() => setSheetIn(true))
    return () => cancelAnimationFrame(raf)
  }, [expanded])

  // Gesto: arrastrar el tirador hacia abajo recoge la hoja (umbral
  // 90 px); si no llega, vuelve a su sitio. El botón ⌄ sigue siendo
  // el camino principal.
  function handleDragStart(e: ReactTouchEvent) {
    dragStartYRef.current = e.touches[0].clientY
    dragYRef.current = 0
    setDragging(true)
  }
  function handleDragMove(e: ReactTouchEvent) {
    const dy = Math.max(0, e.touches[0].clientY - dragStartYRef.current)
    dragYRef.current = dy
    setDragY(dy)
  }
  function handleDragEnd() {
    setDragging(false)
    if (dragYRef.current >= 90) onExpandedChange?.(false)
    else { setDragY(0); dragYRef.current = 0 }
  }

  // Al cambiar de pestaña (compact) la hoja se recoge sola a
  // mini-barra: la música sigue sonando, pero no tapa el contenido
  // de la pestaña nueva. Se vuelve a abrir con la ▲ en cualquier
  // pestaña.
  useEffect(() => {
    if (compact && expanded) onExpandedChange?.(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact])

  // Reproductor local.
  const [localTracks, setLocalTracks] = useState<LocalTrack[]>([])
  const [localIndex, setLocalIndex] = useState(0)
  const [localPlaying, setLocalPlaying] = useState(false)
  const [customErr, setCustomErr] = useState('')
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // Música local NATIVA (app instalada de Android): canciones del
  // teléfono leídas con MediaStore, sin elegirlas una por una.
  // En web nativeMusic es false y no se muestra nada de esto.
  const nativeMusic = deviceMusicSupported()
  // Reproductor NATIVO (ExoPlayer) en la app instalada: el audio sale
  // del WebView y no se corta al salir ni al apagar la pantalla. En
  // web (vista previa) sigue el <audio> de siempre.
  const useNativePlayer = audioServiceSupported()
  const [deviceSongs, setDeviceSongs] = useState<DeviceSong[]>(() => loadCachedDeviceSongs(profileId))
  const [deviceLoaded, setDeviceLoaded] = useState(false)
  const [deviceLoading, setDeviceLoading] = useState(false)
  const [deviceStatus, setDeviceStatus] = useState('')
  const [deviceQuery, setDeviceQuery] = useState('')
  // Tiempo del <audio> / reproductor nativo para la barrita de minutos.
  const [trackTime, setTrackTime] = useState({ current: 0, duration: 0 })

  function deviceToTrack(song: DeviceSong): LocalTrack {
    return {
      name: song.artist ? `${song.title} — ${song.artist}` : song.title,
      url: deviceSongUrl(song),
      durationMs: song.durationMs,
      // URI cruda para el reproductor nativo (ExoPlayer la abre
      // directo; la WebView necesita el convertFileSrc de arriba).
      nativeUri: song.uri,
    }
  }

  // Solo canciones locales: una entrada guardada vale solo si es una
  // canción del teléfono (URI content:// de MediaStore). Cualquier
  // otra cosa (p. ej. resto de la lista vieja de YouTube) no entra.
  function isLocalDeviceSong(song: DeviceSong): boolean {
    return typeof song.uri === 'string' && song.uri.startsWith('content://')
  }

  // Al abrir, si ya había una lista de canciones del teléfono guardada
  // (solo metadatos, nunca los archivos), mostrarla sin escanear de
  // nuevo. Las URIs de MediaStore son estables, así que sigue sonando.
  // Además se borra la lista vieja de YouTube si quedó guardada.
  useEffect(() => {
    try { localStorage.removeItem(LEGACY_YT_QUEUE_KEY) } catch { /* noop */ }
    if (!nativeMusic) return
    const cached = loadCachedDeviceSongs(profileId).filter(isLocalDeviceSong)
    if (cached.length > 0) {
      setDeviceSongs(cached)
      setLocalTracks(cached.map(deviceToTrack))
      setDeviceLoaded(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Espejo de `localPlaying` para leerlo dentro de efectos y
  // callbacks sin que el closure quede desfasado.
  const localPlayingRef = useRef(false)
  useEffect(() => { localPlayingRef.current = localPlaying }, [localPlaying])
  // Reintentos al pausarse el <audio> por fuera (pantalla apagada,
  // foco de audio): como mucho 3 seguidos; al sonar se resetea. Sin
  // tope, un sistema que pausa en bucle reintentaría sin parar.
  const audioResumeTriesRef = useRef(0)

  const currentLocal = localTracks[localIndex] || null
  const anyPlaying = localPlaying
  const statusTitle = currentLocal ? cleanTrackName(currentLocal.name) : 'Música local'
  // Total para la barrita grande del reproductor expandido.
  const bigSeekTotal = trackTime.duration || (currentLocal?.durationMs ? currentLocal.durationMs / 1000 : 0)

  // ¿La canción actual suena por el reproductor NATIVO? Se calcula
  // de forma síncrona en el render (antes era un ref que se fijaba en
  // un efecto DESPUÉS del render y onCanPlay podía arrancar el
  // <audio> además de ExoPlayer). En nativo el <audio> no debe sonar
  // nunca, ni siquiera al cargar el src, o sonarían las dos fuentes
  // juntas.
  const isNativeAudio = useNativePlayer && !!currentLocal?.nativeUri
  // Título CORTO para la mini-barra: el nombre de la canción; el
  // título completo sigue en la hoja y en Media Session.
  const miniTitle = currentLocal ? cleanTrackName(currentLocal.name) : 'Música local'

  // Avisar arriba (App) para la mini-barra / barrita de actividad.
  useEffect(() => {
    onPlayingChange?.({ playing: anyPlaying, title: statusTitle, source: 'local' })
  }, [anyPlaying, statusTitle, onPlayingChange])

  // Mantener pantalla encendida mientras suena. Fallback silencioso.
  useEffect(() => {
    if (!anyPlaying || !keepScreenOn) {
      void Promise.resolve(wakeLockRef.current?.release()).catch(() => undefined)
      wakeLockRef.current = null
      return
    }
    let cancelled = false
    requestWakeLock().then((lock) => {
      if (cancelled) { void Promise.resolve(lock?.release()).catch(() => undefined); return }
      wakeLockRef.current = lock
    })
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        requestWakeLock().then((lock) => { wakeLockRef.current = lock })
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisible)
      void Promise.resolve(wakeLockRef.current?.release()).catch(() => undefined)
      wakeLockRef.current = null
    }
  }, [anyPlaying, keepScreenOn])

  // Música en segundo plano (solo app nativa): mientras suena, se
  // mantiene el servicio en primer plano "PULSO · Sonando" para que
  // Android no duerma la WebView al salir de la app o apagar la
  // pantalla. Al pausar, el servicio se para. ANTES no había servicio
  // y la música se cortaba al salir de la app: el Wake Lock solo
  // funciona con la pantalla encendida y la app visible.
  useEffect(() => {
    // En la app nativa el servicio lo maneja el reproductor
    // (playNativeUrl / pauseNative); aquí no se toca.
    if (useNativePlayer) return
    if (!anyPlaying) { void stopAudioService(); return }
    void startAudioService(statusTitle)
    return () => { void stopAudioService() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyPlaying, statusTitle, useNativePlayer])

  // Sesión de medios NATIVA (pantalla de bloqueo / ajustes rápidos):
  // título, artista y estado del audio y del servicio. Sin esto el
  // teléfono no muestra controles (build 37). Se manda también en
  // pausa para que la tarjeta de medios ofrezca reanudar.
  useEffect(() => {
    void updateMedia(statusTitle, 'PULSO · Música local', anyPlaying)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusTitle, anyPlaying])

  // Botones de la notificación de medios (bloqueo): play/pausa/
  // anterior/siguiente llegan desde el plugin nativo.
  const mediaActionRef = useRef<(action: MediaControlAction) => void>(() => undefined)
  useEffect(() => {
    mediaActionRef.current = (action: MediaControlAction) => {
      if (action === 'play') {
        setLocalPlaying(true)
      } else if (action === 'pause') {
        setLocalPlaying(false)
      } else if (action === 'next') {
        if (localTracks.length > 1) playLocal((localIndex + 1) % localTracks.length)
      } else if (action === 'previous') {
        if (localTracks.length > 1) playLocal((localIndex - 1 + localTracks.length) % localTracks.length)
      }
    }
  })
  useEffect(() => {
    let handle: { remove: () => Promise<void> } | null = null
    let cancelled = false
    void addMediaControlListener((action) => { mediaActionRef.current(action) }).then((h) => {
      if (cancelled) { void h?.remove(); return }
      handle = h
    })
    return () => { cancelled = true; void handle?.remove() }
  }, [])

  // Barrita de minutos con el reproductor nativo: la posición se
  // pregunta cada medio segundo (el <audio> no suena en nativo y su
  // onTimeUpdate no dispara).
  useEffect(() => {
    if (!useNativePlayer || !anyPlaying) return
    const id = window.setInterval(() => {
      void getNativePosition().then((p) => {
        if (!p) return
        const pos = p.positionMs / 1000
        setTrackTime({ current: pos, duration: p.durationMs > 0 ? p.durationMs / 1000 : 0 })
      })
    }, 500)
    return () => window.clearInterval(id)
  }, [anyPlaying, useNativePlayer])

  // El reproductor nativo avisa cuando termina la canción o falla:
  // avanzar la cola igual que el onEnded del <audio>, o pausar si
  // la canción local falló. El handler vive en un ref para no
  // re-suscribirse con valores desfasados.
  const playerEventRef = useRef<(ev: { type: PlayerEventType; message?: string }) => void>(() => undefined)
  useEffect(() => {
    playerEventRef.current = (ev: { type: PlayerEventType; message?: string }) => {
      if (ev.type === 'ended') {
        if (localTracks.length > 1) {
          playLocal((localIndex + 1) % localTracks.length)
        }
      } else if (ev.type === 'error') {
        setLocalPlaying(false)
      }
    }
  })
  useEffect(() => {
    if (!useNativePlayer) return
    let handle: { remove: () => Promise<void> } | null = null
    let cancelled = false
    void addPlayerEventListener((ev) => { playerEventRef.current(ev) }).then((h) => {
      if (cancelled) { void h?.remove(); return }
      handle = h
    })
    return () => { cancelled = true; void handle?.remove() }
  }, [useNativePlayer])

  // Media Session (local, web): controles de la pantalla de bloqueo /
  // notificación (play, pausa, anterior, siguiente).
  // ANTES, al pausar se borraba el metadata (ms.metadata = null) y
  // el efecto salía sin registrar los handlers: la notificación de
  // la pantalla de bloqueo perdía la canción y los botones, y ya no
  // se podía reanudar ni cambiar de canción desde ahí (había que
  // volver a abrir la app). Ahora el metadata y los 4 handlers
  // quedan registrados mientras haya una canción cargada (suene o
  // no), así la pantalla de bloqueo siempre responde. Solo se
  // limpian cuando no hay canción.
  useEffect(() => {
    if (useNativePlayer) return
    const ms = navigator.mediaSession
    if (!ms) return
    if (!currentLocal) {
      try { ms.metadata = null } catch { /* noop */ }
      return
    }
    try {
      ms.metadata = new MediaMetadata({
        title: cleanTrackName(currentLocal.name),
        artist: 'PULSO · Música local',
        album: 'Entrena con pulso',
        artwork: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
      })
      ms.setActionHandler('play', () => { void audioRef.current?.play().catch(() => undefined) })
      ms.setActionHandler('pause', () => audioRef.current?.pause())
      ms.setActionHandler('previoustrack', () => playLocal((localIndex - 1 + localTracks.length) % localTracks.length))
      ms.setActionHandler('nexttrack', () => playLocal((localIndex + 1) % localTracks.length))
    } catch { /* noop */ }
    return () => {
      try {
        ms.setActionHandler('play', null); ms.setActionHandler('pause', null)
        ms.setActionHandler('previoustrack', null); ms.setActionHandler('nexttrack', null)
      } catch { /* noop */ }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localPlaying, localIndex, currentLocal])

  // Liberar las URLs locales al desmontar (son solo de esta sesión).
  useEffect(() => () => {
    localTracks.forEach((t) => URL.revokeObjectURL(t.url))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Pide el permiso de Música y audio y lee las canciones del teléfono
  // (solo en la app nativa). La lista queda guardada en este teléfono.
  async function loadDeviceSongs() {
    setDeviceLoading(true)
    setDeviceStatus('Buscando tus canciones…')
    const songs = await listDeviceSongs()
    setDeviceLoading(false)
    if (songs.length === 0) {
      const granted = await hasDeviceMusicPermission()
      setDeviceStatus(granted
        ? 'No se encontró música en este teléfono (se listan canciones de más de 30 segundos).'
        : 'Sin permiso de Música y audio. Actívalo en Ajustes → PULSO → Permisos → Música y audio.')
      return
    }
    const localOnly = songs.filter(isLocalDeviceSong)
    setDeviceSongs(localOnly)
    saveCachedDeviceSongs(profileId, localOnly)
    setLocalTracks(localOnly.map(deviceToTrack))
    setLocalIndex(0)
    setLocalPlaying(true)
    setDeviceLoaded(true)
    setDeviceStatus(`${localOnly.length} canciones encontradas en tu teléfono.`)
  }

  function pickLocalFiles(files: FileList | null) {
    if (!files || files.length === 0) return
    localTracks.forEach((t) => URL.revokeObjectURL(t.url))
    const tracks: LocalTrack[] = Array.from(files)
      .filter((f) => f.type.startsWith('audio/') || /\.(mp3|m4a|wav|ogg|flac|aac)$/i.test(f.name))
      .map((f) => ({ name: f.name, url: URL.createObjectURL(f) }))
    if (tracks.length === 0) {
      setCustomErr('No se encontró ningún archivo de audio en esa selección. Elige MP3 u otro audio de tu teléfono.')
      return
    }
    setCustomErr('')
    setLocalTracks(tracks)
    setLocalIndex(0)
    setLocalPlaying(true)
  }

  function playLocal(index: number) {
    if (localTracks.length === 0) return
    setLocalIndex(index)
    setLocalPlaying(true)
  }

  // Quitar una canción de la lista (también de la lista guardada del
  // teléfono cuando es una canción del dispositivo).
  function removeLocalTrack(index: number) {
    const removed = localTracks[index]
    if (!removed) return
    const next = localTracks.filter((_, i) => i !== index)
    setLocalTracks(next)
    if (localIndex > index) setLocalIndex(localIndex - 1)
    else if (localIndex === index) {
      setLocalIndex(Math.max(0, Math.min(localIndex, next.length - 1)))
      if (next.length === 0) setLocalPlaying(false)
    }
    const remainingSongs = deviceSongs.filter((s) => deviceSongUrl(s) !== removed.url)
    if (remainingSongs.length !== deviceSongs.length) {
      setDeviceSongs(remainingSongs)
      saveCachedDeviceSongs(profileId, remainingSongs)
    }
    try { URL.revokeObjectURL(removed.url) } catch { /* noop */ }
  }

  function moveLocalTrack(index: number, dir: -1 | 1) {
    const j = index + dir
    if (j < 0 || j >= localTracks.length) return
    const next = [...localTracks]
    const tmp = next[index]
    next[index] = next[j]
    next[j] = tmp
    setLocalTracks(next)
    if (localIndex === index) setLocalIndex(j)
    else if (localIndex === j) setLocalIndex(index)
    // La lista del teléfono sigue el mismo orden.
    const movedSongs = next
      .map((t) => deviceSongs.find((s) => deviceSongUrl(s) === t.url))
      .filter((s): s is DeviceSong => !!s)
    if (movedSongs.length === deviceSongs.length && deviceSongs.length > 0) {
      setDeviceSongs(movedSongs)
      saveCachedDeviceSongs(profileId, movedSongs)
    }
  }

  /** Adelantar en la canción que suena (barrita de minutos). */
  function seekLocal(frac: number) {
    const total = trackTime.duration || (currentLocal?.durationMs ? currentLocal.durationMs / 1000 : 0)
    if (!total) return
    const t = Math.min(1, Math.max(0, frac)) * total
    if (useNativePlayer) {
      void seekNative(Math.round(t * 1000))
      setTrackTime((prev) => ({ ...prev, current: t }))
      return
    }
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = t
    setTrackTime((prev) => ({ ...prev, current: t }))
  }

  // Cuando cambia la canción local, el <audio> ya tiene el nuevo src por
  // render; al pasar a playing se reproduce en el efecto de abajo.
  // El <audio> vive siempre montado (fuera de los condicionales) para
  // que no se corte al cambiar de pestaña. Si el audio aún no cargó
  // el nuevo src (readyState < 2), NO se llama a play(): antes su
  // rechazo ponía localPlaying=false aunque el usuario había dado a
  // Reproducir, y el botón quedaba desfasado. En ese caso arranca
  // solo al dispararse onCanPlay.
  // EN LA APP NATIVA el motor es ExoPlayer (playNativeUrl): el
  // <audio> solo queda para las canciones locales sin URI nativa
  // (archivo elegido a mano, blob:) y para la vista previa web.
  useEffect(() => {
    const audio = audioRef.current
    const shouldPlayLocal = localPlaying && currentLocal
    if (useNativePlayer) {
      const localNativeUrl = currentLocal?.nativeUri
      if (localPlaying && currentLocal && localNativeUrl) {
        audio?.pause()
        void playNativeUrl(localNativeUrl, cleanTrackName(currentLocal.name), 'PULSO · Música local')
      } else if (shouldPlayLocal && audio) {
        // Sin URI nativa (blob: de archivo elegido): <audio> web.
        void pauseNative()
        if (audio.readyState >= 2) void audio.play().catch(() => undefined)
      } else {
        void pauseNative()
        audio?.pause()
      }
      return
    }
    if (!audio) return
    if (shouldPlayLocal) {
      if (audio.readyState >= 2 && !audio.paused) return
      if (audio.readyState >= 2) void audio.play().catch(() => undefined)
    } else {
      audio.pause()
    }
  }, [localPlaying, localIndex, currentLocal])

  function togglePlay() {
    if (!currentLocal) return
    setLocalPlaying(!localPlaying)
  }

  // Una sola raíz. La hoja expandida es CASI A PANTALLA COMPLETA
  // (92dvh menos el borde inferior del dock — ver
  // .pulso-player-sheet en index.css — estilo app nativa) con scroll
  // interno. Por defecto todo es mini-barra (también en Entrenar);
  // la hoja solo se abre al tocar ▲. Entra deslizando desde abajo
  // (sheetIn) y se recoge arrastrando el tirador (dragY) o con el
  // botón ⌄.
  return (
    <div
      ref={sheetRef}
      className={!expanded
        ? 'pulso-dock flex w-full min-w-0 max-w-full items-center gap-1 overflow-hidden rounded-2xl px-2 py-2 min-[480px]:gap-2'
        : 'pulso-player-sheet overflow-y-auto rounded-t-3xl border border-base-300 bg-base-100 shadow-xl shadow-night/20 transition-transform duration-300 ease-out'}
      style={expanded ? { transform: dragging ? `translateY(${dragY}px)` : `translateY(${sheetIn ? 0 : 100}%)`, opacity: sheetIn || dragging ? 1 : 0 } : undefined}
    >
      {!expanded ? (
        <>
          <button
            onClick={togglePlay}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-pulso text-night"
            aria-label={anyPlaying ? 'Pausar música' : 'Reproducir música'}
          >
            {anyPlaying ? <IconPause className="h-5 w-5" /> : <IconPlay className="h-5 w-5" />}
          </button>
          <div className="min-w-0 flex-1 overflow-hidden">
            <p className="max-w-full truncate text-sm font-bold" title={miniTitle}><span className="hidden min-[400px]:inline" aria-hidden="true">🎵 </span>{miniTitle}</p>
            <p className="pulso-dock-soft max-w-full truncate text-xs">{localPlaying ? 'Sonando…' : 'En pausa'} · Música local</p>
            {currentLocal && (
              <SeekBar current={trackTime.current} total={trackTime.duration || (currentLocal.durationMs ? currentLocal.durationMs / 1000 : 0)} onSeek={seekLocal} dark />
            )}
          </div>
          {localTracks.length > 1 && (
            <>
              <button
                onClick={() => playLocal((localIndex - 1 + localTracks.length) % localTracks.length)}
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10"
                aria-label="Canción anterior"
              >
                <IconSkipBack className="h-4 w-4" />
              </button>
              <button
                onClick={() => playLocal((localIndex + 1) % localTracks.length)}
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10"
                aria-label="Siguiente canción"
              >
                <IconSkipForward className="h-4 w-4" />
              </button>
            </>
          )}
          <button
            onClick={() => onExpandedChange?.(true)}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10"
            aria-label="Expandir reproductor"
          >
            <IconChevronUp className="h-4 w-4" />
          </button>
          <button
            onClick={onHide}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10"
            aria-label="Esconder música en la esquina"
            aria-expanded={true}
            aria-controls="pulso-music-region"
            title="Esconder música"
          >
            <IconChevronRight className="h-5 w-5" />
          </button>
          {/* Sin botón "Entrenar →" en la mini-barra: la ▲ siempre
              abre la hoja expandida, y ese botón robaba el espacio
              del título, que se cortaba como "Músic…". En el mapa
              inmersivo la ▲ abre la hoja sobre el mapa. */}
        </>
      ) : (
        <div className="flex h-full flex-col px-4 pb-4 pt-1">
          <div
            className="touch-none select-none pb-2 pt-1"
            onTouchStart={handleDragStart}
            onTouchMove={handleDragMove}
            onTouchEnd={handleDragEnd}
          >
            <div className="mx-auto h-1.5 w-12 rounded-full bg-base-300" />
          </div>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-base font-bold">🎵 Música para entrenar</h3>
            <button
              onClick={() => onExpandedChange?.(false)}
              className="inline-flex shrink-0 items-center gap-1 min-h-11 rounded-full bg-base-200 px-3 py-1.5 text-xs font-bold text-base-content"
              aria-label="Recoger reproductor"
            >
              <IconChevronDown className="h-4 w-4" /> Recoger
            </button>
          </div>

          {/* Portada grande + título de la canción que suena. */}
          <div className="mt-3 flex flex-col items-center">
            <div className="flex aspect-video w-full max-w-md items-center justify-center rounded-3xl bg-teal/10 text-6xl">🎵</div>
            <p className="mt-3 w-full truncate text-center text-lg font-bold">
              {currentLocal ? cleanTrackName(currentLocal.name) : 'Sin canción'}
            </p>
            <p className="text-sm text-base-content/70">
              {localTracks.length > 0
                ? `${localIndex + 1} de ${localTracks.length} · ${localPlaying ? 'Sonando…' : 'En pausa'}`
                : 'Música local · sin canción'}
            </p>
          </div>

          {/* Barra grande + controles grandes. */}
          <div className="mt-4">
            <SeekBar large current={trackTime.current} total={bigSeekTotal} onSeek={seekLocal} />
            <div className="mt-3 flex items-center justify-center gap-6">
              <button
                onClick={() => { if (localTracks.length > 1) playLocal((localIndex - 1 + localTracks.length) % localTracks.length) }}
                disabled={localTracks.length < 2}
                className="flex h-14 w-14 items-center justify-center rounded-full bg-base-200 text-base-content disabled:opacity-30"
                aria-label="Canción anterior"
              >
                <IconSkipBack className="h-7 w-7" />
              </button>
              <button
                onClick={togglePlay}
                className="flex h-[72px] w-[72px] items-center justify-center rounded-full bg-pulso text-night"
                aria-label={anyPlaying ? 'Pausar música' : 'Reproducir música'}
              >
                {anyPlaying ? <IconPause className="h-9 w-9" /> : <IconPlay className="h-9 w-9" />}
              </button>
              <button
                onClick={() => { if (localTracks.length > 1) playLocal((localIndex + 1) % localTracks.length) }}
                disabled={localTracks.length < 2}
                className="flex h-14 w-14 items-center justify-center rounded-full bg-base-200 text-base-content disabled:opacity-30"
                aria-label="Siguiente canción"
              >
                <IconSkipForward className="h-7 w-7" />
              </button>
            </div>
          </div>

          <p className="mt-2 text-center text-xs text-base-content/70">Sigue sonando con la pantalla apagada y al salir de la app.</p>

          <div className="mt-3 space-y-3">
            {nativeMusic ? (
              <>
                <PulsoBtn variant="teal" className="w-full" onClick={() => void loadDeviceSongs()} disabled={deviceLoading}>
                  {deviceLoading ? '🔍 Buscando…' : deviceLoaded ? '🔄 Actualizar mis canciones' : '🎵 Mis canciones del teléfono'}
                </PulsoBtn>
                {deviceStatus && <p className="rounded-xl bg-base-200 p-2 text-sm text-base-content/70">{deviceStatus}</p>}
                {deviceSongs.length > 0 && (
                  <input
                    className={inputCls}
                    value={deviceQuery}
                    onChange={(e) => setDeviceQuery(e.target.value)}
                    placeholder="Buscar por título o artista…"
                  />
                )}
              </>
            ) : null}
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              multiple
              className="hidden"
              onChange={(e) => { pickLocalFiles(e.target.files); e.target.value = '' }}
            />
            <PulsoBtn variant="teal" className="w-full" onClick={() => fileInputRef.current?.click()}>
              {nativeMusic ? '📂 …o elegir archivos a mano' : '📂 Elegir archivos de mi teléfono'}
            </PulsoBtn>
            {customErr && <p className="rounded-xl bg-error/15 p-2 text-sm font-semibold text-base-content">{customErr}</p>}

            {localTracks.length > 0 && (
              <div className="space-y-1">
                {localTracks
                  .map((t, i) => ({ t, i }))
                  .filter(({ t }) => !deviceQuery.trim() || t.name.toLowerCase().includes(deviceQuery.trim().toLowerCase()))
                  .map(({ t, i }) => (
                    <div key={t.url} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${i === localIndex ? 'bg-teal/10 font-bold text-teal-dark' : 'bg-base-200 text-base-content'}`}>
                      <button onClick={() => playLocal(i)} className="min-w-0 flex-1 truncate text-left">
                        {i === localIndex && localPlaying ? <IconPlay className="mr-1 inline h-3.5 w-3.5 align-middle" /> : null}{cleanTrackName(t.name)}
                      </button>
                      {t.durationMs ? <span className="shrink-0 text-xs text-base-content/70">{formatDuration(t.durationMs)}</span> : null}
                      <button onClick={() => moveLocalTrack(i, -1)} disabled={i === 0} aria-label="Subir en la lista" className="inline-flex shrink-0 items-center justify-center p-1 disabled:opacity-30"><IconArrowUp className="h-4 w-4" /></button>
                      <button onClick={() => moveLocalTrack(i, 1)} disabled={i === localTracks.length - 1} aria-label="Bajar en la lista" className="inline-flex shrink-0 items-center justify-center p-1 disabled:opacity-30"><IconArrowDown className="h-4 w-4" /></button>
                      <button onClick={() => removeLocalTrack(i)} aria-label="Quitar de la lista" className="inline-flex shrink-0 items-center justify-center p-1"><IconX className="h-4 w-4" /></button>
                    </div>
                  ))}
                <button
                  className="w-full text-center text-sm text-base-content/70 underline"
                  onClick={() => {
                    localTracks.forEach((t) => URL.revokeObjectURL(t.url))
                    setLocalTracks([])
                    setLocalPlaying(false)
                    setLocalIndex(0)
                    setDeviceSongs([])
                    setDeviceLoaded(false)
                    setDeviceStatus('')
                    setDeviceQuery('')
                    clearCachedDeviceSongs(profileId)
                  }}
                >
                  Quitar lista local
                </button>
              </div>
            )}
            {localTracks.length === 0 && (
              <p className="rounded-xl bg-base-200 p-2 text-sm text-base-content/70">Aún no elegiste canciones. Toca «Mis canciones del teléfono» para leer las de tu teléfono.</p>
            )}
          </div>

          <div className="flex items-center justify-between rounded-xl bg-sage-100 px-3 py-2">
            <span className="text-sm font-semibold text-teal-dark">🔆 Mantener pantalla encendida</span>
            {/* Toggle de pantalla encendida (spec §8.1, patrón
                corregido): nunca texto blanco sobre lila (antes
                `bg-teal text-white`, 3,17:1). Prendido = tinte rosa
                con texto oscuro y borde primary (10,66:1); apagado =
                base-300 con texto oscuro (10,54:1). El borde
                transparente en apagado mantiene el tamaño. */}
            <button
              role="switch"
              aria-checked={keepScreenOn}
              onClick={() => setKeepScreenOn(!keepScreenOn)}
              className={`rounded-full border px-3 py-1 text-sm font-bold ${keepScreenOn ? 'border-primary bg-primary/15 text-base-content' : 'border-transparent bg-base-300 text-base-content'}`}
            >
              {keepScreenOn ? 'Sí' : 'No'}
            </button>
          </div>
        </div>
      )}
      {/* El <audio> local siempre montado; con controles solo en la
          hoja expandida con música local. */}
      <audio
        ref={audioRef}
        className={expanded && currentLocal && (!useNativePlayer || !currentLocal.nativeUri) ? 'mt-3 w-full' : 'hidden'}
        controls
        preload="metadata"
        src={isNativeAudio ? undefined : currentLocal?.url}
        onCanPlay={() => {
          // En nativo el <audio> NO suena (el motor es ExoPlayer):
          // sin este freno, al cargar el src el elemento arrancaría
          // solo y sonaría junto al nativo.
          if (isNativeAudio) return
          const audio = audioRef.current
          if (!audio || !audio.paused) return
          if (localPlayingRef.current) void audio.play().catch(() => undefined)
        }}
        onPlay={() => {
          audioResumeTriesRef.current = 0
          setLocalPlaying(true)
        }}
        onPause={() => {
          const audio = audioRef.current
          if (!audio) return
          // La canción terminó: onEnded ya avanza la cola o, si no
          // hay siguiente, se espera un instante para no apagar la
          // siguiente antes de que cargue.
          if (audio.ended) {
            window.setTimeout(() => {
              const a = audioRef.current
              if (a && a.ended && a.paused) setLocalPlaying(false)
            }, 150)
            return
          }
          // Pausa EXTERNA (el sistema apagó la pantalla o quitó el
          // foco): la intención sigue siendo sonar, así que se
          // reintenta. La pausa del usuario no llega aquí con la
          // intención en true: togglePlay ya la puso en false antes
          // de pausar el elemento. En modo nativo NO se reintenta:
          // el <audio> no suena ahí y resucitarlo sonaría junto a
          // ExoPlayer (o tras una pausa del usuario).
          if (!isNativeAudio && localPlayingRef.current && audioResumeTriesRef.current < 3) {
            audioResumeTriesRef.current += 1
            window.setTimeout(() => { void audioRef.current?.play().catch(() => setLocalPlaying(false)) }, 400)
          } else if (!isNativeAudio) {
            // En modo nativo un `pause` del <audio> NO gobierna el
            // estado: al pasar de una canción blob (sin nativeUri,
            // por el <audio> web) a una nativa, el `pause` encolado
            // del blob llegaba con isNativeAudio=true y apagaba la
            // nativa sola. El estado nativo lo lleva ExoPlayer.
            setLocalPlaying(false)
          }
        }}
        onEnded={() => {
          if (localTracks.length > 1) playLocal((localIndex + 1) % localTracks.length)
        }}
        onTimeUpdate={() => {
          const audio = audioRef.current
          if (!audio) return
          const duration = Number.isFinite(audio.duration) ? audio.duration : 0
          setTrackTime((prev) => (Math.abs(audio.currentTime - prev.current) >= 0.5 || duration !== prev.duration ? { current: audio.currentTime, duration } : prev))
        }}
        onLoadedMetadata={() => {
          const audio = audioRef.current
          if (!audio) return
          setTrackTime({ current: audio.currentTime, duration: Number.isFinite(audio.duration) ? audio.duration : 0 })
        }}
      />
    </div>
  )
}

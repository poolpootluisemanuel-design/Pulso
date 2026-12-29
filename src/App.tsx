import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react'
import Logo from './components/Logo'
import Auth from './components/Auth'
import Challenges from './components/Challenges'
import Home from './components/Home'
import ProfileTab from './components/ProfileTab'
import Search from './components/Search'
import SessionsTab from './components/SessionsTab'
import RoutesTab from './components/RoutesTab'
import Train from './components/Train'
import MusicPlayer from './components/MusicPlayer'
import Tutorial, { hasSeenTutorial, markTutorialSeen } from './components/Tutorial'
import PermissionsFlow from './components/PermissionsFlow'
import CoachPanel from './components/CoachPanel'
import { setupPushNotifications } from './lib/pushNotifications'
import { hasSeenPermissionsFlow, markPermissionsFlowSeen } from './lib/permissions'
import { App as CapApp } from '@capacitor/app'
import { isAndroid, isNative } from './lib/native'
import { registerBackButton, type BackAction, type BackNavState } from './lib/backButton'
import type { TrainActivity, TrainBackHandle } from './components/Train'
import type { SearchBackHandle } from './components/Search'
import type { SessionsBackHandle } from './components/SessionsTab'
import type { RoutesBackHandle } from './components/RoutesTab'
import AdminPanel from './components/AdminPanel'
import Businesses from './components/Businesses'
import { AlertBanner, Avatar, PulsoBtn, PulsoCard, Segmented, ThemeToggle } from './components/ui'
import { applyThemeChrome, initialDarkTheme } from './lib/theme'
import { haptic } from './lib/haptics'
import { IconCalendar, IconChevronLeft, IconCompass, IconDots, IconHome, IconPlay, IconTarget, IconTrophy, IconUser, IconUsers } from './components/icons'
import { CommunityFeed } from './components/Community'
import UpdatePrompt from './components/UpdatePrompt'
import GuestGate from './components/GuestGate'
import { enterGuestMode, exitGuestMode, isGuestMode, GUEST_PROFILE } from './lib/guest'
import { checkAppUpdate, type RemoteVersion } from './lib/appUpdate'
import { checkForLiveUpdate, notifyLiveUpdateReady } from './lib/liveUpdates'
import { getCurrentUser, getProfile, isAdminUser, isNetworkError, listAllWorkouts, listBusinesses, listChallenges, listPosts, listProfiles, listSessions, listWorkouts, mode, pendingSyncCount, saveProfile, syncOutbox } from './lib/store'
import type { AuthUser, Business, Challenge, Post, Profile, SessionItem, Workout } from './lib/types'
import type { RecommendedRoute } from './lib/routes'
import { detectZone } from './lib/utils'

// Navegación principal (diseño 5 pestañas aprobado 2026-12-19,
// spec-diseno-5-pestanas.md): Inicio · Sesiones · Entrenar al
// centro (botón rosa grande) · Retos · Más. Comunidad, Explorar
// y Perfil viven dentro de Más. Entrenar se sigue manteniendo
// montado siempre para no cortar GPS ni música.
type Tab = 'inicio' | 'sesiones' | 'entrenar' | 'retos' | 'mas'

const NAV_TABS: { id: Tab; label: string; icon: ComponentType<{ className?: string }> }[] = [
  { id: 'inicio', label: 'Inicio', icon: IconHome },
  { id: 'sesiones', label: 'Sesiones', icon: IconCalendar },
  { id: 'entrenar', label: 'Entrenar', icon: IconTarget },
  { id: 'retos', label: 'Retos', icon: IconTrophy },
  { id: 'mas', label: 'Más', icon: IconDots },
]

export default function App() {
  // Etapa 0: tema global único. Inicial = elección guardada o, si
  // Luis nunca eligió, el sistema en cada arranque. Solo se
  // persiste al alternar el interruptor (o al migrar la elección
  // vieja de Entrenar); montar la app no congela el tema.
  const [dark, setDark] = useState(initialDarkTheme)
  useEffect(() => {
    applyThemeChrome(dark)
  }, [dark])
  useEffect(() => {
    try {
      if (!localStorage.getItem('pulso_theme')) {
        const legacy = localStorage.getItem('pulso_entrenar_theme')
        if (legacy) localStorage.setItem('pulso_theme', legacy === 'dark' ? 'dark' : 'light')
      }
    } catch { /* noop */ }
  }, [])
  const toggleTheme = () => setDark((v) => {
    try { localStorage.setItem('pulso_theme', !v ? 'dark' : 'light') } catch { /* noop */ }
    return !v
  })
  const themeName = dark ? 'pulso-dark' : 'pulso'
  const [user, setUser] = useState<AuthUser | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  // Modo invitado: ver la app sin cuenta (vista previa). El invitado
  // ve sesiones, mapa, rutas, comunidad, negocios y retos, pero no
  // puede apuntarse, crear, publicar, chatear ni grabar con GPS: esas
  // acciones abren la hoja GuestGate. La bandera vive en
  // localStorage (ver lib/guest.ts) y sobrevive al cerrar la app.
  const [guest, setGuest] = useState(() => isGuestMode())
  const [guestGate, setGuestGate] = useState(false)
  // Vista de la pantalla de acceso al salir de invitado para crear
  // cuenta: el registro, no el login.
  const [authView, setAuthView] = useState<'login' | 'register' | 'recover'>('login')
  const [tab, setTab] = useState<Tab>('inicio')
  const [loading, setLoading] = useState(true)
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [sessions, setSessions] = useState<SessionItem[]>([])
  const [workouts, setWorkouts] = useState<Workout[]>([])
  const [challenges, setChallenges] = useState<Challenge[]>([])
  const [posts, setPosts] = useState<Post[]>([])
  const [businesses, setBusinesses] = useState<Business[]>([])
  // Panel de administración: solo el dueño (su correo o is_admin).
  const admin = isAdminUser(user, profile)
  const [allWorkouts, setAllWorkouts] = useState<Workout[]>([])
  // Remontaje por botón atrás (T3, spec §2.B): SOLO cuando hace
  // falta parar algo que vive en el componente. `trainKey` solo
  // remonta Train al salir de Entrenar con grabación GPS activa
  // (para detener el watch y dejarla pausada); con el GPS parado
  // no se remonta nada: Train vive montado y oculto con `hidden`,
  // así que `goHome()` conserva el borrador y la hoja. El detalle
  // y la tarjeta de publicar de Train, el perfil de Search y el
  // mapa de SessionsTab ya NO se cierran por remontaje: cada hijo
  // expone su cierre dirigido en su ref (ver abajo) y atrás lo
  // llama sin desmontar nada. `sessionsKey` queda solo como
  // respaldo si el ref del mapa no estuviera registrado.
  const [trainKey, setTrainKey] = useState(0)
  const [sessionsKey, setSessionsKey] = useState(0)
  // Cierres dirigidos de los hijos (T3.1): cada hijo registra aquí
  // si tiene sub-vista abierta y cómo cerrarla sin remontar.
  // App los lee en cada pulsación de atrás (vía navRef).
  const trainBackRef = useRef<TrainBackHandle | null>(null)
  const searchBackRef = useRef<SearchBackHandle | null>(null)
  // Fase 2 (D3): el feed vive en Inicio, así que su hoja de perfil
  // (CommunityFeed) registra aquí su cierre, con el mismo patrón ref
  // y la misma posición en el orden que la de Buscar.
  const feedBackRef = useRef<SearchBackHandle | null>(null)
  // Fase 5 (N8): la vista previa «Ver como me ven» de Perfil
  // registra aquí su cierre, mismo patrón y misma posición.
  const profileBackRef = useRef<SearchBackHandle | null>(null)
  const sessionsBackRef = useRef<SessionsBackHandle | null>(null)
  // Fase 3: el mapa inmersivo de Rutas tiene su propio ref (mismo
  // patrón que Sesiones); solo una de las dos pestañas está montada
  // a la vez, así que 'close-map' prueba Rutas y luego Sesiones.
  const routesBackRef = useRef<RoutesBackHandle | null>(null)
  // La música empieza siempre recogida en mini-barra; se expande
  // cuando Luis toca la ▲, en cualquier pestaña. Al cambiar de
  // pestaña se recoge sola (ver MusicPlayer: compact la recoge).
  const [musicExpanded, setMusicExpanded] = useState(false)
  // Dock escondido en la esquina inferior derecha (pedido de Luis):
  // solo queda una flechita de 48 px sobre las pestañas. MusicPlayer
  // sigue montado dentro del contenedor deslizado, así que no se
  // pierde canción, cola ni estado. Preferencia local persistente.
  const [musicHidden, setMusicHidden] = useState(() => {
    try { return localStorage.getItem('pulso_music_hidden') === '1' } catch { return false }
  })
  const setMusicHiddenPersist = (v: boolean) => {
    setMusicHidden(v)
    try { localStorage.setItem('pulso_music_hidden', v ? '1' : '0') } catch { /* noop */ }
  }
  const musicShowRef = useRef<HTMLButtonElement | null>(null)
  const hideMusic = () => {
    const focusInside = document.getElementById('pulso-music-region')?.contains(document.activeElement)
    setMusicHiddenPersist(true)
    if (focusInside) requestAnimationFrame(() => musicShowRef.current?.focus())
  }
  const showMusic = () => {
    const focusOnShow = document.activeElement === musicShowRef.current
    setMusicHiddenPersist(false)
    if (focusOnShow) requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('#pulso-music-region [aria-label="Esconder música en la esquina"]')?.focus())
  }
  // Actividad en curso de Entrenar (GPS / música): para la barrita que
  // aparece al cambiar de pestaña y vuelve a Entrenar al tocarla.
  const [activity, setActivity] = useState<TrainActivity>({ gps: null, music: null })
  // Modo offline: sin internet la app entra con los datos guardados en
  // el teléfono, nunca se queda en blanco ni en "Cargando" para siempre.
  const [online, setOnline] = useState(() => navigator.onLine)
  const [pending, setPending] = useState(0)
  const [slowLoad, setSlowLoad] = useState(false)
  // Error real al cargar (no de red): se muestra con botón
  // Reintentar en vez de dejar la app vacía en silencio. Sin
  // internet no es error: se entra con el espejo local.
  const [loadError, setLoadError] = useState('')
  // Versión nueva esperando: main.tsx avisa con 'pulso-sw-update'
  // cuando el service worker nuevo ya se descargó. Mostrar el aviso
  // y que Luis toque Actualizar (skipWaiting + recarga) en vez de
  // tener que borrar el caché para ver cada ajuste.
  const [updateAvailable, setUpdateAvailable] = useState(false)
  // Ruta recomendada elegida en Rutas → "Recorrer esta ruta":
  // Entrenar abre el GPS con esa ruta como guía lila.
  const [guideRoute, setGuideRoute] = useState<RecommendedRoute | null>(null)
  // Botón flotante "+ Crear" de Sesiones: cada toque suma 1 y
  // SessionsTab abre el formulario.
  const [createSignal, setCreateSignal] = useState(0)
  // Mapa inmersivo: SessionsTab o RoutesTab avisan cuando su vista
  // de mapa a pantalla completa está abierta, para esconder el FAB "+"
  // (el contenedor inmersivo lo taparía; crear se hace desde su
  // pastilla flotante) y el encabezado, y subir el dock de música a
  // z-40. El encabezado y la navegación no se tocan: el contenedor
  // inmersivo es fixed y los tapa solo mientras está abierto.
  const [mapImmersive, setMapImmersive] = useState(false)
  // Sesiones queda montada tras la primera visita (oculta con CSS):
  // su mapa no se destruye ni recarga estilo/tiles al cambiar de
  // pestaña. No se monta al arrancar para no competir con Inicio.
  const [sessionsVisited, setSessionsVisited] = useState(false)
  // Precarga Mapbox en idle tras cargar la app: solo estilo, sprite,
  // un rango de glifos y TileJSON, sin tiles (cuota consciente).
  // No corre grabando GPS ni con ahorro de datos/red muy lenta.
  useEffect(() => {
    if (loading || !profile || activity.gps?.active || !navigator.onLine) return
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection
    if (conn?.saveData || conn?.effectiveType === 'slow-2g' || conn?.effectiveType === '2g') return
    let cancelled = false
    let idleId: number | null = null
    const delayId = window.setTimeout(() => {
      const run = () => {
        if (cancelled) return
        void import('./lib/mapPreload').then((m) => {
          // Si empezó a grabar GPS (o cambió el tema) mientras el
          // chunk bajaba, la limpieza ya canceló: no precargar.
          if (!cancelled) return m.preloadMapboxStyle(dark)
          return undefined
        }).catch(() => undefined)
      }
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback
      if (ric) idleId = ric(run, { timeout: 5000 })
      else run()
    }, 2500)
    return () => {
      cancelled = true
      window.clearTimeout(delayId)
      const cic = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback
      if (idleId !== null && cic) cic(idleId)
    }
  }, [loading, profile, dark, activity.gps?.active])
  // B5 + pulido 1.0.19: el dock real (#pulso-music) mide ~88 px
  // (mini-barra con SeekBar, más la barrita GPS si graba), así que
  // el contenido quedaba tapado detrás con la reserva vieja. Se
  // mide su altura real al montar, al cambiar de tamaño y cuando
  // cambia lo que contiene (barrita GPS, pestaña, mapa inmersivo)
  // y se escribe en --pulso-music-h; 88 px queda como respaldo
  // inicial en index.css. Con la hoja expandida NO se mide (ver
  // apply). Los usos existentes (.pulso-main,
  // .pulso-map-immersive) se benefician solos.
  useEffect(() => {
    const el = document.getElementById('pulso-music')
    if (!el) return
    const apply = () => {
      // Con la hoja expandida el dock mide casi toda la pantalla:
      // no medir (tester 1.0.19) o --pulso-music-h explotaría y el
      // mapa inmersivo colapsaría. Se conserva la última altura de
      // mini-barra; al recoger, el efecto re-mide solo.
      if (musicExpanded) return
      // Altura real renderizada (pulido 1.0.19): rect, no solo
      // offsetHeight, y nunca menos que la mini-barra con SeekBar.
      const h = Math.max(el.getBoundingClientRect().height, el.offsetHeight)
      if (h > 0) document.documentElement.style.setProperty('--pulso-music-h', `${Math.ceil(h)}px`)
    }
    apply()
    const raf = requestAnimationFrame(apply)
    const ro = new ResizeObserver(apply)
    ro.observe(el)
    // El hijo (mini-barra u hoja) cambia de altura sin que el
    // contenedor fijo siempre avise: observarlo también.
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    window.addEventListener('resize', apply)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      window.removeEventListener('resize', apply)
    }
  }, [musicExpanded, musicHidden, activity.gps?.active, tab, mapImmersive, profile?.id])
  // Sub-vistas dentro de Más (diseño 5 pestañas): menú principal
  // y, desde ahí, Comunidad (publicaciones/buscar), Explorar
  // (rutas/negocios/coaches) y Perfil (perfil/admin). Al tocar la
  // pestaña Más se vuelve a su menú; atrás desde una sub-vista
  // también (close-mas-subview). El feed sigue además en Inicio.
  const [masView, setMasView] = useState<'menu' | 'comunidad' | 'explorar' | 'perfil'>('menu')
  const [comunidadView, setComunidadView] = useState<'publicaciones' | 'buscar'>('publicaciones')
  const [explorarView, setExplorarView] = useState<'rutas' | 'negocios' | 'coaches'>('rutas')
  const [perfilView, setPerfilView] = useState<'perfil' | 'admin'>('perfil')
  function goTab(t: Tab) {
    if (t !== tab) haptic(10)
    if (t === 'sesiones') setSessionsVisited(true)
    if (t === 'mas') {
      setMasView('menu')
      setComunidadView('publicaciones')
      setExplorarView('rutas')
      setPerfilView('perfil')
    }
    setTab(t)
  }
  // Destinos directos dentro de Más (avatar del encabezado,
  // «Registrar manual», dibujar ruta desde Entrenar).
  function goMas(view: 'comunidad' | 'explorar' | 'perfil') {
    setMasView(view)
    if (view === 'comunidad') setComunidadView('publicaciones')
    if (view === 'explorar') setExplorarView('rutas')
    if (view === 'perfil') setPerfilView('perfil')
    setTab('mas')
  }
  // Botón atrás nativo de Android (T3, spec §2.B): un solo listener
  // de Capacitor App, solo en nativo, con el orden de
  // `src/lib/backButton.ts` (hoja de música → hoja abierta → mapa
  // inmersivo → update → sub-vista → Inicio → salir). El listener se registra una vez y
  // lee el estado ACTUAL en cada pulsación desde `navRef` (que se
  // actualiza tras cada render): si leyera el estado del montaje,
  // atrás respondería con datos viejos. `handleBackAction` solo usa
  // setters estables, así que el registro no se repite.
  // En la web no se registra nada: el atrás del navegador no cambia.
  const goHome = useCallback(() => {
    setMasView('menu')
    setComunidadView('publicaciones')
    setExplorarView('rutas')
    setPerfilView('perfil')
    setTab('inicio')
  }, [])
  const handleBackAction = useCallback((action: BackAction) => {
    switch (action.type) {
      case 'collapse-music':
        setMusicExpanded(false)
        break
      case 'close-session-chat':
        // Fase 3 (spec §3.4): la hoja de chat se cierra con atrás
        // antes que el mapa y antes de volver a la lista; Luis se
        // queda en la lista de sesiones, sin remontar nada.
        sessionsBackRef.current?.closeChat()
        break
      case 'close-map':
        // Cierre dirigido (T3.1): volver la vista a 'lista' sin
        // remontar, así se conservan el borrador de crear, el chat
        // abierto, los filtros y la caché de RSVP. Solo si el ref
        // no está registrado (no debería pasar con el mapa abierto)
        // se remonta como respaldo. Fase 3: el mapa inmersivo de
        // Rutas cierra igual (su ref va primero; solo una pestaña
        // está montada a la vez).
        if (routesBackRef.current) routesBackRef.current.closeMap()
        else if (sessionsBackRef.current) sessionsBackRef.current.closeMap()
        else setSessionsKey((n) => n + 1)
        break
      case 'dismiss-update':
        // Igual que "Después": solo se descarta esta vez; vuelve a
        // salir al abrir la app.
        setUpdateDismissed(true)
        break
      case 'close-guest-gate':
        setGuestGate(false)
        break
      case 'close-tutorial':
        // Como la X del tutorial: se marca visto para que no vuelva
        // a salir en el próximo arranque. NO se abre el flujo de
        // permisos solo (se abre desde Perfil): atrás es salir, no
        // avanzar el primer uso.
        markTutorialSeen()
        setShowTutorial(false)
        break
      case 'close-permissions':
        markPermissionsFlowSeen()
        setShowPermissions(false)
        break
      case 'close-admin':
        setPerfilView('perfil')
        break
      case 'close-mas-subview':
        // Atrás desde Comunidad/Explorar/Perfil vuelve al menú de
        // Más, sin desmontar Entrenar ni la música.
        setMasView('menu')
        setPerfilView('perfil')
        break
      case 'close-train-subview':
        // Cierra detalle/publicar sin remontar ni salir: Luis se
        // queda en Entrenar con su borrador y su hoja intactos.
        trainBackRef.current?.closeSubview()
        break
      case 'close-search-profile':
        // Cierra el perfil sin desmontar nada: Luis se queda en
        // Buscar con sus filtros intactos, o en el feed de Inicio
        // con su scroll intacto (Fase 2, D3: la misma hoja
        // PublicProfile en los dos sitios, misma posición en el
        // orden — hoja abierta —, spec §3.4), o en Perfil con su
        // formulario intacto (Fase 5, N8: «Ver como me ven»).
        // Solo uno de los tres refs puede estar abierto a la vez
        // (pestañas excluyentes).
        searchBackRef.current?.closeSubview()
        feedBackRef.current?.closeSubview()
        profileBackRef.current?.closeSubview()
        break
      case 'leave-train':
        // Remontar Train SOLO con grabación GPS activa, para
        // detener el watch y dejarla pausada y reanudable desde
        // localStorage (ver comentario de trainKey). Con el GPS
        // parado, solo goHome(): Train sigue montado y oculto, y
        // conserva borrador, hoja y detalle tal cual.
        if (action.gpsWasActive) setTrainKey((n) => n + 1)
        goHome()
        break
      case 'go-home':
        goHome()
        break
      case 'exit':
        // Solo en la raíz y solo en Android: registrar el listener
        // desactiva el salir por defecto, así que hay que salir
        // explícito. En iOS no hay botón atrás y en web `exitApp`
        // no existe (lanza excepción), por eso el guarda.
        if (isAndroid()) void CapApp.exitApp()
        break
    }
  }, [goHome])
  const navRef = useRef<BackNavState>({
    musicExpanded: false, mapImmersive: false, updateOpen: false,
    guestGate: false, showTutorial: false, showPermissions: false,
    perfilView: 'perfil', masSubviewOpen: false, trainSubviewOpen: false,
    searchProfileOpen: false, sessionChatOpen: false,
    tab: 'inicio', gpsActive: false,
  })
  useEffect(() => {
    navRef.current = {
      musicExpanded, mapImmersive, guestGate, showTutorial,
      showPermissions, perfilView, masSubviewOpen: masView !== 'menu', tab,
      // El modal está abierto si hay versión y no se descartó. Las
      // sub-vistas las avisan los hijos por sus refs (sus efectos
      // corren antes que este, así que el valor está al día).
      updateOpen: updateInfo !== null && !updateDismissed,
      trainSubviewOpen: trainBackRef.current?.hasSubview === true,
      // Hoja de perfil abierta: desde Buscar, desde el feed de
      // Inicio (Fase 2, D3) o desde «Ver como me ven» en Perfil
      // (Fase 5, N8); misma hoja, misma posición en el orden.
      searchProfileOpen: searchBackRef.current?.hasSubview === true || feedBackRef.current?.hasSubview === true || profileBackRef.current?.hasSubview === true,
      // Hoja de chat de sesión abierta (Fase 3, spec §3.4): se
      // cierra con atrás antes que el mapa inmersivo.
      sessionChatOpen: sessionsBackRef.current?.hasChat === true,
      gpsActive: activity.gps?.active === true,
    }
  })
  useEffect(() => {
    if (!isNative()) return
    return registerBackButton(() => navRef.current, handleBackAction)
  }, [handleBackAction])
  // Entrar como invitado desde la pantalla de acceso: se guarda la
  // bandera y se recargan las listas públicas.
  function goGuest() {
    enterGuestMode()
    setGuest(true)
    setLoading(true)
    loadAll()
  }
  // Salir de invitado para crear cuenta: se quita la bandera y se
  // vuelve a la pantalla de acceso en la vista de registro.
  function goCreateAccount() {
    exitGuestMode()
    setGuest(false)
    setGuestGate(false)
    setUser(null)
    setProfile(null)
    setAuthView('register')
  }
  // Aviso de actualización del APK (version.json remoto): si hay
  // versión nueva, sale el modal con "Actualizar ahora" / "Después".
  // "Después" solo lo cierra esta vez; vuelve a salir al abrir la app.
  // También se revisa en modo invitado: el aviso es del APK, no de la cuenta.
  const [updateInfo, setUpdateInfo] = useState<RemoteVersion | null>(null)
  const [updateDismissed, setUpdateDismissed] = useState(false)
  useEffect(() => {
    if (!user && !guest) return
    let alive = true
    void checkAppUpdate().then((v) => { if (alive && v) setUpdateInfo(v) })
    return () => { alive = false }
  }, [user, guest])
  // inicio con sesión, nunca en la pantalla de acceso y nunca en web
  // (los permisos solo existen en la app nativa). Se guardan en
  // localStorage para no volver a salir solos; se reabren desde Perfil.
  const [showTutorial, setShowTutorial] = useState(false)
  const [showPermissions, setShowPermissions] = useState(false)
  const firstRunRef = useRef(false)
  useEffect(() => {
    if (!user || !profile || guest || firstRunRef.current) return
    firstRunRef.current = true
    if (!hasSeenTutorial()) setShowTutorial(true)
    else if (isNative() && !hasSeenPermissionsFlow()) setShowPermissions(true)
  }, [user, profile])
  // Notificaciones push (solo app nativa; en web setupPushNotifications
  // devuelve null al instante y no hace nada). Una vez por sesión, sin
  // bloquear el login: si no hay Firebase configurado, no se registra
  // token y la app sigue igual (ver docs-push-firebase.md).
  const pushSetupRef = useRef(false)
  useEffect(() => {
    if (!user || pushSetupRef.current) return
    pushSetupRef.current = true
    void setupPushNotifications(user.id).catch(() => undefined)
  }, [user])
  useEffect(() => {
    const onUpdate = () => setUpdateAvailable(true)
    window.addEventListener('pulso-sw-update', onUpdate)
    return () => window.removeEventListener('pulso-sw-update', onUpdate)
  }, [])

  // La app ya se instala desde Chrome (íconos PWA subidos): Luis pidió
  // quitar la leyenda de cómo instalar y el banner propio, así que no
  // hay ningún texto de instalación. Chrome muestra su propio prompt
  // cuando toca, sin leyenda nuestra.

  const loadAll = useCallback(async () => {
    setLoadError('')
    try {
      // Modo invitado: solo lecturas públicas, sin sesión ni usuario.
      // Cada lista se protege por separado: si la base no deja leer
      // algo sin cuenta, esa lista queda vacía (estado vacío honesto)
      // en vez de dejar la app en blanco o con un error que asuste.
      // Nunca se inventan datos de demostración.
      if (isGuestMode()) {
        const [ps, ss, ch, po, bu] = await Promise.all([
          listProfiles().catch(() => [] as Profile[]),
          listSessions().catch(() => [] as SessionItem[]),
          listChallenges().catch(() => [] as Challenge[]),
          listPosts().catch(() => [] as Post[]),
          listBusinesses().catch(() => [] as Business[]),
        ])
        setProfiles(ps); setSessions(ss); setChallenges(ch); setPosts(po); setBusinesses(bu)
        setWorkouts([])
        setUser(null)
        setProfile(GUEST_PROFILE)
        setPending(pendingSyncCount())
        return
      }
      const me = await getCurrentUser()
      setUser(me)
      if (!me) { setLoading(false); return }
      const prof = await getProfile(me.id)
      setProfile(prof)
      // Cada lectura tiene timeout de 5 s en store.ts y usa el espejo
      // local si Supabase no responde: sin internet entra igual.
      // Cada lista se protege por separado (igual que el camino
      // invitado): si UNA falla con error no-de-red, las demás
      // igual se cargan en vez de perderse todas.
      const [ps, ss, ch, po, bu] = await Promise.all([
        listProfiles().catch(() => [] as Profile[]),
        listSessions().catch(() => [] as SessionItem[]),
        listChallenges().catch(() => [] as Challenge[]),
        listPosts().catch(() => [] as Post[]),
        listBusinesses().catch(() => [] as Business[]),
      ])
      setProfiles(ps); setSessions(ss); setChallenges(ch); setPosts(po); setBusinesses(bu)
      setWorkouts(await listWorkouts(me.id))
      // Admin: entrenamientos de todos para las estadísticas del panel.
      if (isAdminUser(me, prof)) setAllWorkouts(await listAllWorkouts())
      // Si algo se hizo sin internet, se sube ahora que hay red.
      if (navigator.onLine) setPending(await syncOutbox())
      else setPending(pendingSyncCount())
    } catch (e) {
      // Nunca quedarse en "Cargando" para siempre: si algo falló, se
      // muestra lo que haya (sesión local / espejo) o la pantalla de acceso.
      // Pero si hay internet y el error NO es de red, se avisa: antes
      // la app se veía vacía sin explicación.
      if (navigator.onLine && !isNetworkError(e)) {
        setLoadError(e instanceof Error ? e.message : 'No se pudieron cargar tus datos.')
      }
      setPending(pendingSyncCount())
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { loadAll() }, [loadAll])

  // Live Updates (Capgo, Fase 1): confirmar al plugin que este
  // paquete cargó bien (notifyAppReady) APENAS React monta, ANTES
  // de cargar datos. Antes se confirmaba solo cuando loading pasaba
  // a false, y con conexión inestable la carga de datos podía tardar
  // más de 30 s: el plugin tomaba el paquete por roto y el botón
  // «Volver a la versión anterior» se saboteaba solo (restauraba la
  // buena y luego la devolvía a la rota por no confirmar a tiempo).
  // appReady significa «el paquete montó», no «los datos llegaron».
  useEffect(() => { notifyLiveUpdateReady() }, [])

  // Live Updates (Capgo, Fase 1): verificar si hay paquete web nuevo
  // DESPUÉS de que la pantalla principal ya cargó. La descarga es en
  // segundo plano y se activa al siguiente inicio (next): nunca se
  // recarga a mitad de sesión ni de grabación GPS. Sin servidor o
  // sin internet no pasa nada: la app sigue normal.
  const liveUpdateCheckedRef = useRef(false)
  useEffect(() => {
    if (loading || liveUpdateCheckedRef.current) return
    liveUpdateCheckedRef.current = true
    void checkForLiveUpdate()
  }, [loading])

  // Zona por GPS (Isla Mujeres, no "Cancún centro" fijo): la zona
  // por defecto al crear cuenta era siempre "Cancún centro". Si el
  // perfil todavía trae esa zona por defecto y el permiso de ubicación
  // YA está concedido (Luis ya lo dio para el GPS), se detecta en
  // silencio y se corrige. Si el permiso no está concedido, NO se
  // pregunta al abrir (molestaría): se detecta desde Perfil con el
  // botón "Detectar mi zona con GPS". Una sola vez por teléfono.
  const zoneCheckedRef = useRef(false)
  useEffect(() => {
    if (!profile || guest || profile.zone !== 'Cancún centro' || zoneCheckedRef.current) return
    zoneCheckedRef.current = true
    try {
      if (localStorage.getItem('pulso_zone_auto') === '1') return
      localStorage.setItem('pulso_zone_auto', '1')
    } catch { return }
    if (!('geolocation' in navigator)) return
    const nav = navigator as Navigator & { permissions?: { query: (o: { name: string }) => Promise<{ state: string }> } }
    const tryDetect = () => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const z = detectZone(pos.coords.latitude, pos.coords.longitude)
          if (z && z !== profile.zone) {
            const updated = { ...profile, zone: z }
            void saveProfile(updated).then(() => setProfile(updated)).catch(() => undefined)
          }
        },
        () => undefined,
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }
      )
    }
    // Solo si el permiso ya está concedido: sin prompt al abrir.
    nav.permissions?.query({ name: 'geolocation' }).then(
      (res) => { if (res.state === 'granted') tryDetect() },
      () => undefined
    ).catch(() => undefined)
  }, [profile])

  // Seguridad extra: si la carga tarda más de 6 s, avisar en vez de
  // dejar la pantalla de carga fija.
  useEffect(() => {
    if (!loading) return
    const t = setTimeout(() => setSlowLoad(true), 6000)
    return () => clearTimeout(t)
  }, [loading])

  // Al volver internet: subir lo hecho offline y recargar.
  // En modo invitado no hay nada que subir: solo recargar listas.
  useEffect(() => {
    const goOnline = () => {
      setOnline(true)
      if (guest) { loadAll(); return }
      void syncOutbox().then((n) => { setPending(n); loadAll() })
    }
    const goOffline = () => { setOnline(false); setPending(pendingSyncCount()) }
    window.addEventListener('online', goOnline)
    window.addEventListener('offline', goOffline)
    return () => {
      window.removeEventListener('online', goOnline)
      window.removeEventListener('offline', goOffline)
    }
  }, [loadAll, guest])

  // Aviso de versión nueva: toca Actualizar y la app recarga con el
  // ajuste nuevo, sin borrar caché ni datos. Se muestra también en
  // la pantalla de acceso, para que el aviso no dependa de entrar.
  // Fase 1: banner de update como `alert` de DaisyUI (AlertBanner).
  const updateBanner = updateAvailable ? (
    <AlertBanner variant="info" action={(
      <PulsoBtn variant="coral" size="sm" onClick={() => window.__pulsoApplyUpdate?.()}>
        Actualizar
      </PulsoBtn>
    )}>
      ✨ Hay una versión nueva de PULSO
    </AlertBanner>
  ) : null

  if (loading) {
    return (
      <div data-theme={themeName} className="flex min-h-dvh items-center justify-center bg-base-100">
        <div className="text-center">
          <Logo size={72} withWordmark />
          <p className="mt-3 text-lg font-black text-base-content">Cargando PULSO…</p>
          {slowLoad && <p className="mt-2 px-6 text-sm text-base-content/60">Tardando… si no tienes internet, la app entra en modo offline con tus datos guardados.</p>}
        </div>
      </div>
    )
  }

  // Sin perfil no se entra (en invitado loadAll pone el perfil de
  // solo lectura GUEST_PROFILE); sin usuario y sin invitado, acceso.
  if (!profile) {
    return (
      <div data-theme={themeName} className="min-h-dvh bg-base-100 font-sans text-base-content">
        {updateBanner}
        <Auth onDone={() => { setLoading(true); loadAll() }} onGuest={goGuest} initialView={authView} />
      </div>
    )
  }
  if (!user && !guest) {
    return (
      <div data-theme={themeName} className="min-h-dvh bg-base-100 font-sans text-base-content">
        {updateBanner}
        <Auth onDone={() => { setLoading(true); loadAll() }} onGuest={goGuest} initialView={authView} />
      </div>
    )
  }

  // Etapa 0: tema global en la raíz; claro y oscuro visten
  // cabecera, pestañas, dock, hojas y todas las pantallas.
  return (
    <div data-theme={themeName} className="min-h-dvh bg-base-100 font-sans text-base-content">
      {/* Encabezado claro (paleta cálida 2026-11-18): logo PULSO, avatar.
          Sin campana: el punto rojo era falso (se prendía con cualquier
          publicación, no con algo nuevo para ti). */}
      {/* Encabezado: se esconde mientras el mapa inmersivo está
          abierto; en el teléfono se asomaba una franja del encabezado
          por encima del mapa. La pastilla flotante del mapa (← Lista
          + título + Crear) ya cubre esa navegación. */}
      {!mapImmersive && (
      <header className="pulso-header sticky top-0 z-10 border-b border-base-300 bg-base-100/95 px-4 pb-3 text-base-content shadow-sm">
        <div className="mx-auto flex max-w-2xl items-center justify-between">
          <div className="flex items-center gap-2">
            <Logo size={36} />
            <div>
              <p className="text-lg font-black leading-none tracking-wide">PULSO</p>
              <p className="pulso-text-soft text-[11px]">Entrena con pulso · {profile.zone}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="hidden rounded-full bg-base-200 px-2.5 py-1 text-[11px] font-bold text-base-content sm:block">
              {!online ? '● Sin internet' : guest ? '● Explorando' : mode === 'supabase' ? '● En línea' : '● Modo local'}
            </span>
            <ThemeToggle dark={dark} onToggle={toggleTheme} />
            {guest ? (
              <PulsoBtn variant="coral" size="sm" onClick={goCreateAccount}>Crear cuenta</PulsoBtn>
            ) : (
              <button onClick={() => goMas('perfil')} aria-label="Mi perfil" className="pulso-press flex h-11 w-11 items-center justify-center rounded-full">
                <Avatar name={profile.name} size={36} />
              </button>
            )}
          </div>
        </div>
      </header>
      )}

      {/* Aviso de modo invitado: visible en todas las pantallas,
          con el botón para crear cuenta siempre a la mano. */}
      {guest && (
        <AlertBanner variant="info" action={(
          <PulsoBtn variant="coral" size="sm" onClick={goCreateAccount}>Crear cuenta</PulsoBtn>
        )}>
          👀 Estás explorando sin cuenta
        </AlertBanner>
      )}

      {/* Aviso offline: la app sigue funcionando con lo guardado en el
          teléfono. GPS y música local no necesitan internet. */}
      {updateBanner}
      {loadError && (
        <AlertBanner variant="error" action={(
          <PulsoBtn variant="coral" size="sm" onClick={() => { setLoading(true); loadAll() }}>
            Reintentar
          </PulsoBtn>
        )}>
          ⚠️ No se pudieron cargar tus datos: {loadError}
        </AlertBanner>
      )}
      {!online && (
        <AlertBanner variant="warning">
          📶 Sin internet — modo offline. Puedes entrenar con GPS y música local; todo se guarda en el teléfono
          {pending > 0 ? ` y se sube cuando vuelva internet (${pending} por subir).` : ' y se sube cuando vuelva internet.'}
        </AlertBanner>
      )}
      {online && pending > 0 && (
        <AlertBanner variant="info">
          ⏫ Sincronizando tus entrenamientos guardados sin internet ({pending} por subir)…
        </AlertBanner>
      )}

      <main className={`mx-auto max-w-2xl px-4 pt-4 ${activity.gps?.active ? 'pulso-main-gps' : 'pulso-main'}`}>
        {tab === 'inicio' && (
          <div className="pulso-tab-in space-y-4">
            <Home profile={profile} sessions={sessions} workouts={workouts} posts={posts} onRefresh={loadAll} guest={guest} onNeedAccount={() => setGuestGate(true)} onGoSessions={() => goTab('sesiones')} onGoTrain={() => goTab('entrenar')} backButtonRef={feedBackRef} gpsActive={activity.gps?.active === true} />
          </div>
        )}
        {(tab === 'sesiones' || sessionsVisited) && (
          <div className={`pulso-tab-in ${tab === 'sesiones' ? '' : 'hidden'}`} aria-hidden={tab !== 'sesiones'} inert={tab !== 'sesiones'}>
            <SessionsTab key={sessionsKey} profile={profile} sessions={sessions} onRefresh={loadAll} createSignal={createSignal} onCreateConsumed={() => setCreateSignal(0)} guest={guest} onNeedAccount={() => setGuestGate(true)} gpsActive={activity.gps?.active === true} active={tab === 'sesiones'} onMapImmersiveChange={setMapImmersive} backButtonRef={sessionsBackRef} />
          </div>
        )}
        {tab === 'retos' && (
          <div className="pulso-tab-in">
            <Challenges profile={profile} workouts={workouts} challenges={challenges} businesses={businesses} guest={guest} onNeedAccount={() => setGuestGate(true)} />
          </div>
        )}
        {/* Entrenar se mantiene montado SIEMPRE y solo se oculta con CSS:
            antes se desmontaba al cambiar de pestaña y se perdía el GPS
            que se estaba grabando y la música. Así el cronómetro, la ruta
            y el reproductor siguen vivos en cualquier pestaña.
            En modo invitado NO se monta Entrenar: grabar con GPS
            necesita cuenta. Sale una tarjeta que lo explica y lleva
            a crear cuenta (la música sigue en Más → Música local). */}
        {guest ? (
          tab === 'entrenar' ? (
            <div className="space-y-4">
              <h2 className="text-2xl font-black text-base-content">Entrenar</h2>
              <PulsoCard className="p-5 text-center">
                <p className="text-4xl">🏃</p>
                <p className="mt-2 text-lg font-black text-base-content">Grabar con GPS necesita cuenta</p>
                <p className="mt-1 text-sm leading-relaxed text-base-content/70">
                  Para grabar tu ruta, guardar entrenamientos y contar pasos, crea tu cuenta gratis.
                  Mientras, puedes ver las sesiones y las rutas recomendadas sin cuenta.
                </p>
                <div className="mt-4 space-y-2">
                  <PulsoBtn variant="coral" className="w-full" onClick={goCreateAccount}>
                    Crear mi cuenta gratis
                  </PulsoBtn>
                  <button onClick={() => goTab('sesiones')} className="w-full py-2 text-sm font-bold text-base-content underline">
                    Ver sesiones
                  </button>
                </div>
              </PulsoCard>
            </div>
          ) : null
        ) : (
          <div className={`pulso-tab-in ${tab === 'entrenar' ? '' : 'hidden'}`}>
            <Train dark={dark} onToggleTheme={toggleTheme} key={trainKey} profile={profile} workouts={workouts} posts={posts} onRefresh={loadAll} onActivity={(a) => setActivity((prev) => ({ ...prev, gps: a.gps }))} guideRoute={guideRoute} onGuideDone={() => setGuideRoute(null)} backButtonRef={trainBackRef} onSavedGoHome={() => goTab('inicio')} onGoProfile={() => goMas('perfil')} onDrawRoute={() => goMas('explorar')} />
          </div>
        )}
        {tab === 'mas' && (
          <div className="pulso-tab-in space-y-3">
            {masView === 'menu' && (
              <>
                <h2 className="text-2xl font-black text-base-content">Más</h2>
                {([
                  { view: 'comunidad' as const, icon: IconUsers, title: 'Comunidad', sub: 'Publicaciones y buscar gente', bg: 'bg-primary/15' },
                  { view: 'explorar' as const, icon: IconCompass, title: 'Explorar', sub: 'Rutas, negocios y coaches', bg: 'bg-success/20' },
                  { view: 'perfil' as const, icon: IconUser, title: 'Perfil', sub: 'Tu cuenta, entrenamiento y ajustes', bg: 'bg-secondary/20' },
                ]).map((m) => {
                  const Icon = m.icon
                  return (
                    <button key={m.view} onClick={() => goMas(m.view)} className="pulso-press flex w-full items-center gap-3 rounded-[20px] border-[1.5px] border-base-300 bg-base-100 px-4 py-4 text-left shadow-sm">
                      <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${m.bg} text-base-content`}><Icon className="h-6 w-6" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-black text-base-content">{m.title}</span>
                        <span className="block text-sm pulso-text-soft">{m.sub}</span>
                      </span>
                      <span className="text-2xl pulso-text-soft" aria-hidden="true">›</span>
                    </button>
                  )
                })}
                <button onClick={() => { setMusicHiddenPersist(false); setMusicExpanded(true) }} className="pulso-press flex w-full items-center gap-3 rounded-[20px] border-[1.5px] border-base-300 bg-base-100 px-4 py-4 text-left shadow-sm">
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-accent/25 text-base-content"><IconPlay className="h-6 w-6" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-black text-base-content">Música local</span>
                    <span className="block text-sm pulso-text-soft">Tus canciones del teléfono</span>
                  </span>
                  <span className="text-2xl pulso-text-soft" aria-hidden="true">›</span>
                </button>
              </>
            )}
            {masView === 'comunidad' && (
              <>
                <button onClick={() => setMasView('menu')} className="pulso-press flex min-h-11 items-center text-sm font-bold text-base-content">← Más</button>
                <h2 className="text-2xl font-black text-base-content">Comunidad</h2>
                <Segmented
                  value={comunidadView}
                  onChange={setComunidadView}
                  options={[
                    { id: 'publicaciones', label: 'Publicaciones' },
                    { id: 'buscar', label: 'Buscar' },
                  ]}
                />
                {comunidadView === 'publicaciones' && (
                  <CommunityFeed profile={profile} posts={posts} workouts={workouts} onRefresh={loadAll} guest={guest} onNeedAccount={() => setGuestGate(true)} backButtonRef={feedBackRef} gpsActive={activity.gps?.active === true} />
                )}
                {comunidadView === 'buscar' && <Search profiles={profiles} meId={user?.id ?? ''} posts={posts} backButtonRef={searchBackRef} gpsActive={activity.gps?.active === true} />}
              </>
            )}
            {masView === 'explorar' && (
              <>
                <button onClick={() => setMasView('menu')} className="pulso-press flex min-h-11 items-center text-sm font-bold text-base-content">← Más</button>
                <h2 className="text-2xl font-black text-base-content">Explorar</h2>
                <Segmented
                  value={explorarView}
                  onChange={setExplorarView}
                  options={[
                    { id: 'rutas', label: 'Rutas' },
                    { id: 'negocios', label: 'Negocios' },
                    { id: 'coaches', label: 'Coaches' },
                  ]}
                />
                {explorarView === 'rutas' && <RoutesTab profile={profile} posts={posts} onRefresh={loadAll} onRunRoute={(r) => { setGuideRoute(r); goTab('entrenar') }} onMapImmersiveChange={setMapImmersive} backButtonRef={routesBackRef} gpsActive={activity.gps?.active === true} />}
                {explorarView === 'negocios' && <Businesses businesses={businesses} />}
                {explorarView === 'coaches' && <CoachPanel profile={profile} onCreateSession={() => { setCreateSignal((n) => n + 1); goTab('sesiones') }} />}
              </>
            )}
            {masView === 'perfil' && (
              <>
                <button onClick={() => setMasView('menu')} className="pulso-press flex min-h-11 items-center text-sm font-bold text-base-content">← Más</button>
                {perfilView === 'admin' && admin && user ? (
                  <>
                    <button onClick={() => setPerfilView('perfil')} className="pulso-press mb-3 flex min-h-11 items-center text-sm font-bold text-base-content">← Perfil</button>
                    <AdminPanel profiles={profiles} sessions={sessions} posts={posts} businesses={businesses} allWorkouts={allWorkouts} dbAdmin={profile.is_admin === true} onRefresh={loadAll} adminUser={user} adminProfile={profile} currentUserId={user.id} />
                  </>
                ) : !user ? (
                  <div className="space-y-4">
                    <h2 className="text-2xl font-black text-base-content">Perfil</h2>
                    <PulsoCard className="p-5 text-center">
                      <p className="text-4xl">👤</p>
                      <p className="mt-2 text-lg font-black text-base-content">Tu perfil necesita cuenta</p>
                      <p className="mt-1 text-sm leading-relaxed pulso-text-soft">
                        Crea tu cuenta gratis para ver tus datos, tus deportes y tus publicaciones.
                      </p>
                      <PulsoBtn variant="coral" className="mt-4 w-full" onClick={goCreateAccount}>
                        Crear mi cuenta gratis
                      </PulsoBtn>
                    </PulsoCard>
                  </div>
                ) : (
                  <ProfileTab user={user} profile={profile} posts={posts} workouts={workouts} onRefresh={loadAll} onSignOut={() => { setUser(null); setProfile(null) }} onShowTutorial={() => setShowTutorial(true)} onShowPermissions={() => setShowPermissions(true)} onGoAdmin={() => setPerfilView('admin')} gpsActive={activity.gps?.active === true} backButtonRef={profileBackRef} onSavedGoHome={() => goTab('inicio')} />
                )}
              </>
            )}
          </div>
        )}
      </main>

      {/* Reproductor de música + barrita de GPS: UN SOLO contenedor
          fijo. El reproductor vive SIEMPRE montado aquí (nunca se
          desmonta al cambiar de pestaña): ANTES, mientras se grababa
          con GPS, la barrita de GPS REEMPLAZABA a la mini-barra de
          música al salir de Entrenar, así que MusicPlayer se
          desmontaba, el <audio> local se paraba: la música se cortaba
          al cambiar de pestaña. Ahora la barrita de GPS se APILA ENCIMA de la
          mini-barra (el contenido reserva el espacio de las dos con
          .pulso-main-gps) y la música sigue sonando. Con la hoja del
          reproductor expandida la barrita se esconde (si no, empujaba
          la hoja 52 px más arriba y se cortaba el tirador): el estado
          de grabación sigue visible en Entrenar y la barrita vuelve
          al recoger la hoja. En Entrenar la
          música sigue abajo como siempre, porque el GPS ya se ve en
          pantalla. Con el mapa inmersivo abierto el dock sube a z-40
          (el mapa es z-30): la mini-barra queda donde siempre (debajo
          del borde inferior del mapa) y la hoja expandida pinta por
          encima del mapa; MusicPlayer nunca se desmonta. */}
      <div id="pulso-music" className={`pulso-music-dock fixed left-0 right-0 ${mapImmersive || tab === 'entrenar' || musicExpanded ? 'z-40' : 'z-20'} mx-auto w-full min-w-0 max-w-2xl`}>
        {tab !== 'entrenar' && activity.gps?.active && !musicExpanded && (
          <button
            onClick={() => goTab('entrenar')}
            className="mb-2 flex h-11 w-full items-center justify-between gap-2 rounded-full bg-neutral px-4 text-sm font-bold text-neutral-content shadow-xl"
          >
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 animate-pulse rounded-full bg-pulso" />
              {activity.gps.status === 'paused' ? '⏸ Pausado' : '● Grabando'} {String(Math.floor(activity.gps.seconds / 60)).padStart(2, '0')}:{String(activity.gps.seconds % 60).padStart(2, '0')} · {activity.gps.distanceKm.toFixed(2)} km
            </span>
            <span className="ml-auto shrink-0 text-teal">Volver →</span>
          </button>
        )}
        <div id="pulso-music-region" className={`pulso-music-slide ${musicHidden && !musicExpanded ? 'pulso-music-slide-hidden' : ''}`} aria-hidden={musicHidden && !musicExpanded} inert={musicHidden && !musicExpanded}>
          <div className="pulso-music-slide-inner">
            <MusicPlayer
              profileId={profile.id}
              compact={tab !== 'entrenar'}
              expanded={musicExpanded}
              onExpandedChange={(v) => { if (v) setMusicHiddenPersist(false); setMusicExpanded(v) }}
              onPlayingChange={(m) => setActivity((prev) => ({ ...prev, music: m }))}
              onHide={hideMusic}
            />
          </div>
        </div>
        {musicHidden && !musicExpanded && (
          <div className="flex justify-end">
            <button
              ref={musicShowRef}
              onClick={showMusic}
              className="pulso-music-show pulso-press relative flex h-12 w-12 items-center justify-center rounded-full"
              aria-label={activity.music?.playing ? 'Mostrar música, está sonando' : 'Mostrar música'}
              aria-expanded={false}
              aria-controls="pulso-music-region"
              title="Mostrar música"
            >
              <IconChevronLeft className="h-6 w-6" />
              {activity.music?.playing && <span className="absolute right-1 top-1 h-2.5 w-2.5 rounded-full bg-pulso ring-2 ring-[var(--pulso-dock)]" aria-hidden="true" />}
            </button>
          </div>
        )}
      </div>

      {/* Botón flotante para crear sesión: SOLO en la pestaña
          Sesiones (antes salía en todas las pestañas y nadie sabía
          qué creaba el "+"). Con etiqueta "Crear" y texto oscuro
          sobre rosa. Es el único +Crear de la lista (pulido 1.0.19:
          el del encabezado de Sesiones se quitó, se veían dos). Se
          esconde cuando la hoja de música está expandida y en el
          mapa inmersivo (ahí la pastilla trae el suyo). En invitado
          también sale y pide cuenta. Etapa 4: con la lista vacía no
          sale, para no duplicar el «+ Crear sesión» de la tarjeta
          vacía (captura 1.0.27: se veían dos +Crear). */}
      {tab === 'sesiones' && sessions.length > 0 && !musicExpanded && !mapImmersive && (
        <button onClick={() => setCreateSignal((n) => n + 1)} aria-label="Crear sesión"
          className={`pulso-fab pulso-press fixed right-4 z-20 flex h-14 items-center gap-1 rounded-full bg-pulso px-5 text-base font-black text-night shadow-xl shadow-pulso/40 ${activity.gps?.active ? 'pulso-fab-gps' : ''}`}>
          <span className="text-2xl leading-none">+</span> Crear
        </button>
      )}

      <nav className="pulso-nav fixed bottom-0 left-0 right-0 border-t border-base-300 bg-base-100 pulso-card-shadow">
        <div className="mx-auto flex h-full max-w-2xl">
          {NAV_TABS.map((t) => {
            const Icon = t.icon
            // Entrenar al centro: botón rosa grande (maqueta
            // aprobada). Va dentro de la barra, sin sobresalir:
            // encima vive el dock de música y lo taparía.
            if (t.id === 'entrenar') {
              return (
                <button key={t.id} onClick={() => goTab(t.id)} aria-label="Entrenar"
                  className="pulso-press flex h-full flex-1 flex-col items-center justify-center text-[11px] font-black text-base-content">
                  <span className={`flex h-11 w-14 items-center justify-center rounded-full text-night shadow-md shadow-pulso/40 ${tab === 'entrenar' ? 'bg-pulso ring-2 ring-pulso-dark' : 'bg-pulso'}`}>
                    <Icon className="h-6 w-6" />
                  </span>
                  Entrenar
                </button>
              )
            }
            // La pestaña Más se marca activa también dentro de sus
            // sub-vistas (Comunidad/Explorar/Perfil).
            return (
              <button key={t.id} onClick={() => goTab(t.id)} className={`pulso-press flex h-full flex-1 flex-col items-center justify-center text-[11px] font-bold ${tab === t.id ? 'text-base-content' : 'pulso-text-soft'}`}>
                <span className="flex h-9 w-9 items-center justify-center leading-none">
                  <Icon className="h-6 w-6" />
                </span>
                {t.label}
                <span className={`mt-1 h-1 w-6 rounded-full ${tab === t.id ? 'bg-primary' : 'bg-transparent'}`} />
              </button>
            )
          })}
        </div>
      </nav>

      {/* Mini tutorial (4 tarjetas, menos de 30 s) y flujo de permisos:
          hojas flotantes encima del muelle de música, con la navegación
          y la música visibles y sin tapar. */}
      {showTutorial && (
        <Tutorial
          onClose={() => {
            markTutorialSeen()
            setShowTutorial(false)
            if (isNative() && !hasSeenPermissionsFlow()) setShowPermissions(true)
          }}
          onOpenPermissions={() => {
            markTutorialSeen()
            setShowTutorial(false)
            setShowPermissions(true)
          }}
          gpsActive={activity.gps?.active === true}
        />
      )}
      {showPermissions && (
        <PermissionsFlow
          onClose={() => {
            markPermissionsFlowSeen()
            setShowPermissions(false)
          }}
          gpsActive={activity.gps?.active === true}
        />
      )}

      {/* Aviso de actualización del APK: sale al abrir la app cuando
          hay versión nueva en version.json remoto. */}
      {updateInfo && !updateDismissed && (
        <UpdatePrompt version={updateInfo} onLater={() => setUpdateDismissed(true)} gpsActive={activity.gps?.active === true} />
      )}

      {/* Hoja de "Crea tu cuenta gratis": sale en modo invitado al
          tocar apuntarse, crear, publicar o chatear. */}
      {guestGate && (
        <GuestGate onCreateAccount={goCreateAccount} onClose={() => setGuestGate(false)} gpsActive={activity.gps?.active === true} />
      )}
    </div>
  )
}

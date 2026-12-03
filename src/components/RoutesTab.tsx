// Rutas para entrenar (categoría propia, separada de Sesiones):
// explorar rutas recomendadas, verlas en el mapa y elegir una para
// recorrerla con GPS en Entrenar. No crea ni toca inscripciones: la
// ruta solo se pasa como guía a Entrenar (prop onRunRoute).
// Antes esta vista vivía dentro de Sesiones → Mapa → "Rutas"; se
// movió aquí tal cual, sin duplicar componentes: la lista es
// RecommendedRoutes y el mapa es el MapView que ya existía.
//
// Fase 3 (spec §4.6): el mapa fijo de 320 px pasa a mapa inmersivo
// con hoja (mismo contenedor .pulso-map-immersive + MapBottomSheet
// en modo dock que Sesiones → Mapa): mapa a pantalla completa, hoja
// con la lista de rutas (compacta al expandir, como ya hace
// RecommendedRoutes), pastilla flotante con Segmented. La vista
// 'lista' es la lista sin mapa (ahí vuelven a verse el encabezado y
// los tabs de Explorar, que el contenedor inmersivo tapa); por
// defecto se entra en 'mapa', como antes se veía el mapa arriba.
// La ruta seleccionada sigue dibujándose en rosa con borde blanco
// (estilo deportivo) y «Recorrer esta ruta» sigue siendo la guía
// que se pasa a Entrenar (guideRoute intacto, prop onRunRoute).
// El botón «Mostrar las más cercanas a mí» queda dentro de la hoja,
// no flotando sobre el mapa.
// Botón atrás (spec §3.4): la hoja de Rutas sigue el comportamiento
// del mapa inmersivo (ya cubierto): atrás con el mapa abierto vuelve
// a la lista, sin remontar (RoutesBackHandle, patrón ref existente).
//
// Explorar gratis (lote unificado): tres pestañas — Populares (el
// catálogo inicial de ejemplo), Comunidad (rutas que la gente
// compartió en PULSO, leídas de los posts con marcador
// [recorrido:...]) y Mis rutas (las dibujadas por el usuario,
// guardadas en su teléfono) — más crear/dibujar tu ruta con toques
// en el mapa. Al guardar una ruta dibujada se pregunta si se
// comparte en PULSO (el trazo se recorta 100 m en cada extremo y la
// publicación muestra nombre visible y fecha/hora, auditor N1). Las
// rutas Populares/Comunidad de la maqueta son el catálogo inicial de
// ejemplo; Mis rutas empieza vacía, sin datos de demostración.
import { lazy, Suspense, useEffect, useMemo, useState, type MutableRefObject } from 'react'
import type { Post, Profile } from '../lib/types'
import RecommendedRoutes from './RecommendedRoutes'
import type { RouteLocState } from './RecommendedRoutes'
import { RECOMMENDED_ROUTES, estimatedMinutesFor, pointsDistanceKm, routeDistanceKm, routesSortedByZone } from '../lib/routes'
import type { RecommendedRoute, RoutePoint } from '../lib/routes'
import { loadCustomRoutes, saveCustomRoute, deleteCustomRoute, type CustomRoute } from '../lib/customRoutes'
import { buildDrawnRoutePostText, parseRoutePost, SHARE_PRIVACY_TEXT_DRAWN } from '../lib/routeShare'
import { createPost } from '../lib/store'
import { isNative } from '../lib/native'
import { getNativeCurrentPosition } from '../lib/nativeGps'
import MapBottomSheet, { type SheetState } from './MapBottomSheet'
import BatterySaverBanner from './BatterySaverBanner'
import { PulsoBtn, Segmented, inputCls, selectCls } from './ui'

// El mapa (MapLibre, ~1 MB) solo se descarga cuando se abre esta
// pestaña, no en la primera carga de la app.
const MapView = lazy(() => import('./MapView'))
import type { MapMarker } from './MapView'

/** Lo que RoutesTab expone a App para el botón atrás: cómo cerrar
 *  el mapa inmersivo sin remontar (mismo patrón que
 *  SessionsBackHandle). */
export interface RoutesBackHandle {
  /** Vuelve la vista a 'lista'; la ruta seleccionada, el filtro y
   *  la ubicación se conservan. */
  closeMap: () => void
}

type ExploreTab = 'populares' | 'comunidad' | 'mias'

/** Deportes con ritmo estimado para dibujar rutas (ver routes.ts):
 *  solo estos tres tienen tiempo estimado real. */
const DRAW_SPORTS = ['Running', 'Caminata', 'Ciclismo'] as const

export default function RoutesTab({ profile, posts, onRefresh, onRunRoute, onMapImmersiveChange, backButtonRef, gpsActive = false }: {
  profile: Profile
  /** Posts (para la pestaña Comunidad: rutas compartidas). */
  posts: Post[]
  /** Recargar listas tras compartir una ruta (el post nuevo debe
   *  aparecer en Comunidad sin salir de Explorar). */
  onRefresh: () => void
  onRunRoute?: (route: RecommendedRoute) => void
  onMapImmersiveChange?: (active: boolean) => void
  backButtonRef?: MutableRefObject<RoutesBackHandle | null>
  /** Grabación GPS activa: el contenedor inmersivo reserva los 52 px de la barrita «● Grabando…» (Fase 5, 6b). */
  gpsActive?: boolean
}) {
  const [exploreTab, setExploreTab] = useState<ExploreTab>('populares')
  // Primera ruta que se muestra al entrar: la primera de su zona.
  const [selectedRoute, setSelectedRoute] = useState<RecommendedRoute>(
    () => routesSortedByZone(profile.zone)[0] || RECOMMENDED_ROUTES[0]
  )
  // Centro del mapa: GPS del usuario si ya dio permiso, si no su zona
  // (Isla Mujeres si es su zona), nunca siempre Cancún centro.
  const [gpsCenter, setGpsCenter] = useState<{ lat: number; lng: number } | null>(null)
  // Estado de la ubicación pedida a mano (botón de rutas cercanas).
  const [locState, setLocState] = useState<RouteLocState>('idle')
  // Vista Lista / Mapa (como Sesiones): por defecto el mapa
  // inmersivo, que es como se veía antes (mapa arriba, lista abajo).
  const [view, setView] = useState<'lista' | 'mapa'>('mapa')
  // Estado de la hoja inferior inmersiva (contraída / media /
  // expandida). Empieza en media, como Sesiones → Mapa.
  const [sheet, setSheet] = useState<SheetState>('medium')

  // --- Comunidad: rutas compartidas en posts con marcador
  // [recorrido:ruta-<id>|...] (las de GPS, con workoutId normal, no
  // entran: son entrenamientos, no rutas para recorrer). El nombre es
  // la primera línea tras el marcador; el resto, la nota.
  const communityRoutes: RecommendedRoute[] = useMemo(() => {
    const out: RecommendedRoute[] = []
    for (const p of posts) {
      const parsed = parseRoutePost(p.text)
      if (!parsed || !parsed.workoutId.startsWith('ruta-') || parsed.route.length < 2) continue
      const lines = parsed.note.split('\n').map((l) => l.trim()).filter(Boolean)
      out.push({
        id: `comunidad-${p.id}`,
        name: lines[0] || 'Ruta compartida',
        zone: 'Comunidad',
        points: parsed.route,
        // Dificultad y superficie no viajan en el marcador: se
        // muestran neutras, sin inventarlas (el desnivel va «—»).
        difficulty: 'Media',
        surface: 'Sin dato',
        elevationGainM: 0,
        blurb: lines.slice(1).join(' ') || 'Ruta compartida en PULSO.',
        source: 'comunidad',
        authorName: p.author_name,
        elevationUnknown: true,
      })
    }
    return out
  }, [posts])

  // --- Mis rutas: dibujadas por el usuario, en su teléfono.
  const [myRoutes, setMyRoutes] = useState<CustomRoute[]>(() => loadCustomRoutes(profile.id))
  function reloadMyRoutes() {
    setMyRoutes(loadCustomRoutes(profile.id))
  }

  // N8 (parcial): «Guardar» en las tarjetas de ruta — guarda una
  // ruta Popular o de Comunidad en Mis rutas (copia local en el
  // teléfono, sin tocar el catálogo). La clave es el id de origen
  // cuando existe (el id del catálogo/comunidad, o el originId que
  // guarda la copia), y si no, nombre + inicio + fin + distancia:
  // el nombre + inicio solo colisiona entre rutas distintas que
  // salen del mismo punto. La copia guarda su originId al crearse,
  // así su clave coincide con la del original y «Guardada» se
  // detecta bien; las rutas dibujadas (sin origen) usan el
  // respaldo nombre+inicio+fin+distancia.
  function routeSaveKey(r: RecommendedRoute): string {
    const originId = (r as CustomRoute).originId ?? (r.source === 'mia' ? undefined : r.id)
    if (originId) return `origen:${originId}`
    const p = r.points[0]
    const q = r.points[r.points.length - 1]
    const distKm = Math.round(routeDistanceKm(r) * 100) / 100
    return `${r.name}|${p ? `${p.lat},${p.lng}` : ''}|${q ? `${q.lat},${q.lng}` : ''}|${distKm} km`
  }
  const savedRouteKeys = useMemo(() => new Set(myRoutes.map(routeSaveKey)), [myRoutes])
  function saveRouteToMine(r: RecommendedRoute) {
    saveCustomRoute(profile.id, {
      name: r.name,
      zone: r.zone,
      points: r.points,
      difficulty: r.difficulty,
      surface: r.surface,
      blurb: r.blurb,
      originId: r.id,
    })
    reloadMyRoutes()
  }

  // --- Dibujar ruta: toques en el mapa.
  const [drawing, setDrawing] = useState(false)
  const [drawPoints, setDrawPoints] = useState<RoutePoint[]>([])
  // Crear ruta (pantalla completa): nombre, deporte, nota y la
  // pregunta de compartir, con cálculos reales (distancia por
  // haversine, tiempo por ritmo del deporte, desnivel «—»).
  const [showCreate, setShowCreate] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createSport, setCreateSport] = useState<string>('Running')
  const [createDifficulty, setCreateDifficulty] = useState<'Fácil' | 'Media' | 'Exigente'>('Media')
  const [createNote, setCreateNote] = useState('')
  const [createErr, setCreateErr] = useState('')
  const [createSaving, setCreateSaving] = useState(false)
  const drawDistanceKm = pointsDistanceKm(drawPoints)
  const drawEstMin = estimatedMinutesFor(drawDistanceKm, createSport)

  // Al cambiar de pestaña, seleccionar la primera ruta de esa
  // pestaña (si la hay); la selección anterior se conserva al volver
  // solo si sigue en la lista.
  const tabRoutes: RecommendedRoute[] =
    exploreTab === 'populares' ? routesSortedByZone(profile.zone)
    : exploreTab === 'comunidad' ? communityRoutes
    : myRoutes
  useEffect(() => {
    if (tabRoutes.length === 0) return
    if (!tabRoutes.some((r) => r.id === selectedRoute.id)) {
      setSelectedRoute(tabRoutes[0])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exploreTab, communityRoutes, myRoutes])

  // Botón atrás: cerrar el mapa es solo volver la vista a 'lista',
  // sin remontar (la ruta seleccionada, el filtro y la ubicación
  // se conservan).
  useEffect(() => {
    if (!backButtonRef) return
    backButtonRef.current = { closeMap: () => setView('lista') }
    return () => { backButtonRef.current = null }
  }, [backButtonRef])
  // Avisar a App (esconde el encabezado, sube el dock de música a
  // z-40) y bloquear el scroll de la página detrás mientras el mapa
  // inmersivo está abierto.
  const immersive = view === 'mapa'
  useEffect(() => {
    onMapImmersiveChange?.(immersive)
    return () => { onMapImmersiveChange?.(false) }
  }, [immersive, onMapImmersiveChange])
  useEffect(() => {
    if (!immersive) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [immersive])

  // Al entrar, intenta centrar en el GPS si el permiso ya está
  // concedido (sin preguntar de nuevo); si no, centra en su zona.
  useEffect(() => {
    if (!('geolocation' in navigator)) return
    const nav = navigator as Navigator & { permissions?: { query: (o: { name: string }) => Promise<{ state: string }> } }
    nav.permissions?.query({ name: 'geolocation' }).then(
      (res) => {
        if (res.state !== 'granted') return
        navigator.geolocation.getCurrentPosition(
          (pos) => setGpsCenter({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
          () => undefined,
          { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }
        )
      },
      () => undefined
    ).catch(() => undefined)
  }, [])

  // Pide la ubicación actual una sola vez (botón "Mostrar las más
  // cercanas a mí" en Rutas): en nativo con Capacitor, en web con el
  // navegador. Sirve para ordenar las rutas por cercanía y para el
  // marcador "Estás aquí" en el mapa.
  function requestUserPosition() {
    setLocState('loading')
    if (isNative()) {
      void getNativeCurrentPosition().then((p) => {
        if (!p) { setLocState('denied'); return }
        setGpsCenter({ lat: p.lat, lng: p.lng })
        setLocState('idle')
      })
      return
    }
    if (!('geolocation' in navigator)) { setLocState('unavailable'); return }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsCenter({ lat: pos.coords.latitude, lng: pos.coords.longitude })
        setLocState('idle')
      },
      () => setLocState('denied'),
      { enableHighAccuracy: true, timeout: 10000 }
    )
  }

  // Marcador "Estás aquí": tu ubicación actual, si se conoce (al
  // entrar con permiso, o con el botón de rutas cercanas).
  // Así se ve en el mapa si estás lejos del inicio de una ruta.
  const youMarker: MapMarker[] = gpsCenter ? [
    { key: 'yo', lat: gpsCenter.lat, lng: gpsCenter.lng, emoji: '🧍', color: '#0A1B2E', popupHtml: '<b>Estás aquí</b>' },
  ] : []
  // El mapa abre en el deportivo (MapView: 'sport' por defecto, con
  // satélite de respaldo si falla); la elección se guarda.

  const routeMarkers: MapMarker[] = [
    { key: 'r-inicio', lat: selectedRoute.points[0].lat, lng: selectedRoute.points[0].lng, emoji: '🟢', color: '#14B8A6', popupHtml: '<b>Inicio</b>' },
    { key: 'r-fin', lat: selectedRoute.points[selectedRoute.points.length - 1].lat, lng: selectedRoute.points[selectedRoute.points.length - 1].lng, emoji: '🏁', color: '#E63946', popupHtml: '<b>Fin</b>' },
    ...youMarker,
  ]
  // En modo dibujo, los marcadores son los de la ruta que se dibuja.
  const drawMarkers: MapMarker[] = drawPoints.length === 0 ? youMarker : [
    { key: 'd-inicio', lat: drawPoints[0].lat, lng: drawPoints[0].lng, emoji: '🟢', color: '#14B8A6', popupHtml: '<b>Inicio</b>' },
    ...(drawPoints.length > 1 ? [{ key: 'd-fin', lat: drawPoints[drawPoints.length - 1].lat, lng: drawPoints[drawPoints.length - 1].lng, emoji: '🏁', color: '#E63946', popupHtml: '<b>Fin</b>' }] : []),
    ...youMarker,
  ]

  function startDrawing() {
    setDrawPoints([])
    setCreateName('')
    setCreateNote('')
    setCreateErr('')
    setDrawing(true)
    setView('mapa')
    setSheet('medium')
  }

  function stopDrawing() {
    setDrawing(false)
    setDrawPoints([])
  }

  async function saveDrawnRoute(share: boolean) {
    if (drawPoints.length < 2) {
      setCreateErr('Toca al menos dos puntos en el mapa para dibujar la ruta.')
      return
    }
    // N5: una ruta dibujada tiene que medir al menos 100 m.
    if (drawDistanceKm < 0.1) {
      setCreateErr('La ruta es muy corta: dibuja al menos 100 m.')
      return
    }
    const name = createName.trim()
    if (!name) {
      setCreateErr('Ponle un nombre a tu ruta.')
      return
    }
    if (createSaving) return
    setCreateErr(''); setCreateSaving(true)
    try {
      const created = saveCustomRoute(profile.id, {
        name,
        zone: profile.zone,
        points: drawPoints,
        difficulty: createDifficulty,
        surface: 'Sin dato',
        blurb: createNote.trim() || 'Ruta dibujada por mí.',
      })
      if (share) {
        // Al compartir, el trazo se recorta 100 m en cada extremo
        // (auditor N1, en buildDrawnRoutePostText) y la publicación
        // muestra nombre visible y fecha/hora.
        const estMin = drawEstMin ?? 0
        await createPost(profile.id, profile.name, buildDrawnRoutePostText(
          created.id, name, createSport, drawDistanceKm, estMin, drawPoints, createNote,
        ))
        onRefresh()
      }
      reloadMyRoutes()
      setShowCreate(false)
      setDrawing(false)
      setDrawPoints([])
      setExploreTab('mias')
      setSelectedRoute(created)
      setView('mapa')
    } catch (e) {
      setCreateErr(e instanceof Error ? e.message : 'No se pudo guardar la ruta.')
    } finally {
      setCreateSaving(false)
    }
  }

  // N2: banner «Todo gratis en PULSO» y «Crear tu ruta» como TARJETA
  // (antes era solo el botón «✏️ Dibujar mi ruta»).
  const freeBanner = (
    <p className="rounded-3xl bg-teal/10 px-3 py-2 text-center text-sm font-bold text-teal-dark shadow-sm">
      🎉 Todo gratis en PULSO — Explorar, dibujar y recorrer rutas no cuesta nada.
    </p>
  )
  const createRouteCard = (
    <button type="button" onClick={startDrawing} className="flex w-full items-center gap-3 rounded-3xl bg-base-100 p-3 text-left shadow-md ring-1 ring-base-300">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-pulso/15 text-xl" aria-hidden="true">✏️</span>
      <span className="min-w-0 flex-1">
        <span className="block font-bold text-base-content">Crear tu ruta</span>
        <span className="block truncate text-sm text-base-content/60">Dibújala con toques en el mapa</span>
      </span>
      <span className="shrink-0 text-base-content/40" aria-hidden="true">›</span>
    </button>
  )

  const exploreTabs = (
    <Segmented
      value={exploreTab}
      onChange={(id) => setExploreTab(id as ExploreTab)}
      options={[
        { id: 'populares', label: '🏃 Populares' },
        { id: 'comunidad', label: `👥 Comunidad (${communityRoutes.length})` },
        { id: 'mias', label: `⭐ Mis rutas (${myRoutes.length})` },
      ]}
    />
  )

  const tabTitle =
    exploreTab === 'populares' ? 'Rutas recomendadas'
    : exploreTab === 'comunidad' ? 'Rutas de la comunidad'
    : 'Mis rutas'
  const tabCount =
    exploreTab === 'populares' ? RECOMMENDED_ROUTES.length
    : exploreTab === 'comunidad' ? communityRoutes.length
    : myRoutes.length

  // Panel de dibujo (hoja del mapa mientras se dibuja): números
  // reales — distancia por haversine, tiempo por el ritmo del
  // deporte, desnivel «—» (sin dato real de elevación).
  const drawPanel = (
    <div className="space-y-3">
      <p className="text-sm font-bold text-base-content">✏️ Dibujando tu ruta</p>
      <p className="text-xs text-base-content/60">Toca el mapa para añadir puntos. La línea rosa punteada es tu ruta.</p>
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-2xl bg-base-200 p-2">
          <p className="text-lg font-black text-base-content">{drawPoints.length}</p>
          <p className="text-[11px] font-bold text-base-content/60">puntos</p>
        </div>
        <div className="rounded-2xl bg-base-200 p-2">
          <p className="text-lg font-black text-base-content">{drawDistanceKm.toFixed(2)} km</p>
          <p className="text-[11px] font-bold text-base-content/60">distancia</p>
        </div>
        <div className="rounded-2xl bg-base-200 p-2">
          <p className="text-lg font-black text-base-content">{drawEstMin !== null ? `≈${drawEstMin} min` : '—'}</p>
          <p className="text-[11px] font-bold text-base-content/60">tiempo est. ({createSport})</p>
        </div>
      </div>
      <p className="text-xs text-base-content/60">Desnivel: — (sin dato real de elevación).</p>
      <div className="flex gap-2">
        <button type="button" className="btn btn-sm flex-1" disabled={drawPoints.length === 0}
          onClick={() => setDrawPoints((prev) => prev.slice(0, -1))}>↩ Deshacer</button>
        <button type="button" className="btn btn-sm flex-1" disabled={drawPoints.length === 0}
          onClick={() => setDrawPoints([])}>Limpiar</button>
      </div>
      <PulsoBtn variant="coral" className="w-full" disabled={drawPoints.length < 2} onClick={() => setShowCreate(true)}>
        Guardar ruta
      </PulsoBtn>
      <button type="button" className="w-full py-1 text-sm font-bold text-base-content/70 underline" onClick={stopDrawing}>
        Cancelar dibujo
      </button>
    </div>
  )

  const routesList = drawing ? drawPanel : (
    <div className="space-y-2">
      {exploreTab === 'populares' && (
        <RecommendedRoutes
          selectedId={selectedRoute?.id || null}
          onSelect={setSelectedRoute}
          onRun={(r) => onRunRoute?.(r)}
          userZone={profile.zone}
          userPosition={gpsCenter}
          onRequestLocation={requestUserPosition}
          locState={locState}
          compact={view === 'mapa' && sheet === 'expanded'}
          onSave={saveRouteToMine}
          isSaved={(r) => savedRouteKeys.has(routeSaveKey(r))}
        />
      )}
      {exploreTab === 'comunidad' && (
        communityRoutes.length === 0 ? (
          <p className="rounded-xl bg-base-200 p-3 text-center text-sm text-base-content/70">
            Aún nadie compartió una ruta. Cuando alguien comparta la suya desde «Crear ruta», aparecerá aquí.
          </p>
        ) : (
          <RecommendedRoutes
            routes={communityRoutes}
            title="👥 Rutas de la comunidad"
            subtitle="Rutas que la gente compartió en PULSO. Toca una para verla en el mapa."
            selectedId={selectedRoute?.id || null}
            onSelect={setSelectedRoute}
            onRun={(r) => onRunRoute?.(r)}
            userZone={profile.zone}
            userPosition={gpsCenter}
            showZoneFilters={false}
            compact={view === 'mapa' && sheet === 'expanded'}
            onSave={saveRouteToMine}
            isSaved={(r) => savedRouteKeys.has(routeSaveKey(r))}
          />
        )
      )}
      {exploreTab === 'mias' && (
        myRoutes.length === 0 ? (
          <p className="rounded-xl bg-base-200 p-3 text-center text-sm text-base-content/70">
            Aún no tienes rutas propias. Toca «Crear tu ruta» y crea la primera con toques en el mapa.
          </p>
        ) : (
          <RecommendedRoutes
            routes={myRoutes}
            title="⭐ Mis rutas"
            subtitle="Tus rutas dibujadas, guardadas en tu teléfono. Toca una para verla en el mapa."
            selectedId={selectedRoute?.id || null}
            onSelect={setSelectedRoute}
            onRun={(r) => onRunRoute?.(r)}
            userZone={profile.zone}
            userPosition={gpsCenter}
            showZoneFilters={false}
            onDelete={(r) => { deleteCustomRoute(profile.id, r.id); reloadMyRoutes() }}
            compact={view === 'mapa' && sheet === 'expanded'}
          />
        )
      )}
    </div>
  )

  // Vista de lista (sin mapa): encabezado + cambio Lista/Mapa +
  // lista de rutas. Aquí vuelven a verse los tabs de Explorar.
  if (view === 'lista') {
    return (
      <div className="space-y-4">
        <div>
          <h2 className="text-2xl font-black text-base-content">Rutas para entrenar</h2>
          <p className="text-sm text-base-content/70">Explora rutas recomendadas y recórrelas con GPS en Entrenar. Elegir una ruta no te apunta a ninguna sesión.</p>
        </div>
        <BatterySaverBanner />
        {freeBanner}
        {exploreTabs}
        <Segmented
          value={view}
          onChange={(id) => setView(id)}
          options={[
            { id: 'lista', label: '📋 Lista' },
            { id: 'mapa', label: '🗺️ Mapa' },
          ]}
        />
        {!drawing && createRouteCard}
        {routesList}
      </div>
    )
  }

  // Mapa inmersivo (Fase 3): contenedor fixed a pantalla completa,
  // mismo que Sesiones → Mapa. El mapa llena el área sobre la
  // navegación + el dock de música (que quedan visibles y
  // funcionales). La hoja es hija flex (modo dock): el mapa ocupa
  // lo que queda arriba y la atribución de MapLibre queda visible
  // justo encima de la hoja, nunca tapada. En escritorio la hoja es
  // panel lateral. Se sale con ← Rutas (Segmented de la pastilla).
  return (
    <div className={`pulso-map-immersive ${gpsActive ? 'pulso-map-immersive-gps' : ''}`}>
      <div className="relative min-h-0 flex-1">
        <Suspense fallback={<div className="flex h-full items-center justify-center bg-[#EFEAE2] text-sm font-bold text-base-content">🗺️ Cargando mapa…</div>}>
          <MapView
            center={drawing && gpsCenter ? gpsCenter : selectedRoute.points[0]}
            guidePoints={drawing ? undefined : selectedRoute.points}
            drawPoints={drawing ? drawPoints : undefined}
            onMapClick={drawing ? (p) => setDrawPoints((prev) => [...prev, p]) : undefined}
            markers={drawing ? drawMarkers : routeMarkers}
            offlineNote="📶 Sin internet: el mapa necesita internet para cargar las calles."
            immersive
          />
        </Suspense>
        {/* Pastilla flotante: salir a la lista. Segmented único
            (spec §3.3.3), como la de Sesiones → Mapa. Sin botón «+»:
            en Rutas no hay acción de crear; un + muerto sería peor. */}
        <div className="absolute left-2 z-20 flex items-center gap-2" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 10px)' }}>
          <div className="shadow-lg">
            <Segmented
              value="mapa"
              onChange={(id) => { if (id === 'lista') setView('lista') }}
              options={[
                { id: 'lista', label: '← Rutas' },
                { id: 'mapa', label: `🗺️ ${profile.zone}` },
              ]}
            />
          </div>
        </div>
      </div>
      <MapBottomSheet
        dock
        title={tabTitle}
        count={tabCount}
        collapsedTitle={`${tabTitle} (${tabCount})`}
        state={sheet}
        onStateChange={setSheet}
      >
        <div className="space-y-3">
          {freeBanner}
          {exploreTabs}
          {!drawing && createRouteCard}
          {routesList}
        </div>
      </MapBottomSheet>

      {/* Crear ruta (pantalla completa): nombre, deporte y la
          pregunta de compartir, con cálculos reales. */}
      {showCreate && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-base-100">
          <div className="mx-auto max-w-lg space-y-4 p-4 pb-24">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-2xl font-black text-base-content">Crear ruta</h2>
              <button type="button" onClick={() => setShowCreate(false)} aria-label="Cerrar crear ruta"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-base-200 text-lg font-black text-base-content">✕</button>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-2xl bg-base-200 p-3">
                <p className="text-xl font-black text-base-content">{drawDistanceKm.toFixed(2)} km</p>
                <p className="text-[11px] font-bold text-base-content/60">distancia real</p>
              </div>
              <div className="rounded-2xl bg-base-200 p-3">
                <p className="text-xl font-black text-base-content">{drawEstMin !== null ? `≈${drawEstMin} min` : '—'}</p>
                <p className="text-[11px] font-bold text-base-content/60">tiempo estimado</p>
              </div>
              <div className="rounded-2xl bg-base-200 p-3">
                <p className="text-xl font-black text-base-content">—</p>
                <p className="text-[11px] font-bold text-base-content/60">desnivel</p>
              </div>
            </div>
            <label className="block text-sm font-semibold text-base-content">
              <span className="mb-1 block">Nombre de la ruta</span>
              <input className={inputCls} value={createName} onChange={(e) => setCreateName(e.target.value)} placeholder="Ej. Vuelta al malecón" maxLength={48} />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-sm font-semibold text-base-content">
                <span className="mb-1 block">Deporte</span>
                <select className={selectCls} value={createSport} onChange={(e) => setCreateSport(e.target.value)}>
                  {DRAW_SPORTS.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
              <label className="block text-sm font-semibold text-base-content">
                <span className="mb-1 block">Dificultad</span>
                <select className={selectCls} value={createDifficulty} onChange={(e) => setCreateDifficulty(e.target.value as 'Fácil' | 'Media' | 'Exigente')}>
                  <option value="Fácil">Fácil</option>
                  <option value="Media">Media</option>
                  <option value="Exigente">Exigente</option>
                </select>
              </label>
            </div>
            <label className="block text-sm font-semibold text-base-content">
              <span className="mb-1 block">Nota (opcional)</span>
              <input className={inputCls} value={createNote} onChange={(e) => setCreateNote(e.target.value)} placeholder="Cómo es la ruta…" maxLength={200} />
            </label>
            {createErr && <p role="alert" className="alert alert-error py-2 text-sm">{createErr}</p>}
            <div className="rounded-box bg-base-200 p-4 shadow-xs">
              <p className="font-bold text-base-content">¿Compartes tu ruta en PULSO?</p>
              <p className="mt-1 text-sm text-base-content/70">
                {SHARE_PRIVACY_TEXT_DRAWN}
              </p>
              <div className="mt-3 flex gap-2">
                <button type="button" className="btn flex-1" disabled={createSaving} onClick={() => void saveDrawnRoute(false)}>
                  Solo para mí
                </button>
                <button type="button" className="btn btn-primary flex-1" disabled={createSaving} onClick={() => void saveDrawnRoute(true)}>
                  {createSaving ? 'Guardando…' : 'Sí, compartir'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

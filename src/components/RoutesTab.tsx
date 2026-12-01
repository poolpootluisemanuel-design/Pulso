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
import { lazy, Suspense, useEffect, useState, type MutableRefObject } from 'react'
import type { Profile } from '../lib/types'
import RecommendedRoutes from './RecommendedRoutes'
import type { RouteLocState } from './RecommendedRoutes'
import { RECOMMENDED_ROUTES, routesSortedByZone } from '../lib/routes'
import type { RecommendedRoute } from '../lib/routes'
import { isNative } from '../lib/native'
import { getNativeCurrentPosition } from '../lib/nativeGps'
import MapBottomSheet, { type SheetState } from './MapBottomSheet'
import { Segmented } from './ui'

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

export default function RoutesTab({ profile, onRunRoute, onMapImmersiveChange, backButtonRef, gpsActive = false }: { profile: Profile; onRunRoute?: (route: RecommendedRoute) => void; onMapImmersiveChange?: (active: boolean) => void; backButtonRef?: MutableRefObject<RoutesBackHandle | null>; /** Grabación GPS activa: el contenedor inmersivo reserva los 52 px de la barrita «● Grabando…» (Fase 5, 6b). */ gpsActive?: boolean }) {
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
  const routesList = (
    <RecommendedRoutes
      selectedId={selectedRoute?.id || null}
      onSelect={setSelectedRoute}
      onRun={(r) => onRunRoute?.(r)}
      userZone={profile.zone}
      userPosition={gpsCenter}
      onRequestLocation={requestUserPosition}
      locState={locState}
      compact={view === 'mapa' && sheet === 'expanded'}
    />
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
        <Segmented
          value={view}
          onChange={(id) => setView(id)}
          options={[
            { id: 'lista', label: '📋 Lista' },
            { id: 'mapa', label: '🗺️ Mapa' },
          ]}
        />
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
            center={selectedRoute.points[0]}
            guidePoints={selectedRoute.points}
            markers={routeMarkers}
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
        title="Rutas recomendadas"
        count={RECOMMENDED_ROUTES.length}
        collapsedTitle={`Rutas (${RECOMMENDED_ROUTES.length})`}
        state={sheet}
        onStateChange={setSheet}
      >
        {routesList}
      </MapBottomSheet>
    </div>
  )
}

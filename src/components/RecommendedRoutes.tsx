// Rutas recomendadas para correr (estilo Strava): tarjetas con la
// ficha de cada ruta y el trazado sobre el mapa oscuro. La distancia
// se calcula de la polilínea y se muestra como aproximada ("~3.3 km").
// Orden por defecto: el orden original del catálogo (popularidad),
// con las rutas de la zona del usuario primero si se conoce la zona.
// Solo el sort «Distancia» ordena por distancia al inicio de la
// ruta (y necesita la ubicación); los demás sorts ordenan por
// longitud, desnivel o dificultad. Filtros: Cerca de mí /
// Isla Mujeres / Cancún / Todas.
import { useState } from 'react'
import { RECOMMENDED_ROUTES, distanceToRouteStartKm, routesSortedByDistance, routesSortedByZone, routeDistanceKm } from '../lib/routes'
import type { RecommendedRoute, RoutePoint } from '../lib/routes'
import { ChipToggle, PulsoBtn, PulsoCard, Tag } from './ui'

const DIFFICULTY_COLOR: Record<string, string> = {
  // Insignias de dificultad: texto oscuro sobre tinte (patrón
  // corregido §8.1). 'Exigente' usaba text-pulso-dark sobre el tinte
  // (3,45:1, falla AA); 'Fácil' ya pasaba con text-teal-dark y se queda.
  'Fácil': 'bg-teal/10 text-teal-dark',
  'Media': 'bg-amber-100 text-amber-800',
  'Exigente': 'bg-pulso/10 text-base-content',
}

type Filter = 'cerca' | 'isla' | 'cancun' | 'todas'

export type RouteLocState = 'idle' | 'loading' | 'denied' | 'unavailable'

// Orden de Explorar (decisión maqueta): «Todas» mantiene el orden
// original (popularidad); Longitud/Desnivel/Dificultad ordenan de
// menor a mayor. El desnivel sin dato real (rutas dibujadas o de la
// comunidad) va al final al ordenar por desnivel. «Distancia» ordena
// del inicio más cercano al más lejano (Menor 1): necesita la
// ubicación del usuario; sin ella el orden no cambia y se avisa.
type Sort = 'todas' | 'longitud' | 'desnivel' | 'dificultad' | 'distancia'
const SORT_LABEL: Record<Exclude<Sort, 'todas'>, string> = {
  longitud: 'longitud',
  desnivel: 'desnivel',
  dificultad: 'dificultad',
  distancia: 'distancia al inicio',
}
const DIFFICULTY_RANK: Record<string, number> = { 'Fácil': 0, 'Media': 1, 'Exigente': 2 }

export default function RecommendedRoutes({
  selectedId,
  onSelect,
  onRun,
  userZone,
  userPosition,
  onRequestLocation,
  locState = 'idle',
  // Compacto (hoja inmersiva expandida): una línea por ruta (nombre,
  // distancia ~km, chip de dificultad, y "A X.X km del inicio" si hay
  // ubicación), sin los textos largos ni las etiquetas. Los chips de
  // filtro y el botón de ubicación se conservan; la fila seleccionada
  // sigue mostrando "▶ Recorrer esta ruta con GPS".
  compact = false,
  // Lista a mostrar: por defecto el catálogo inicial de ejemplo
  // (RECOMMENDED_ROUTES). Las pestañas Comunidad y Mis rutas pasan
  // su propia lista; los filtros de zona solo aplican al catálogo.
  routes,
  title,
  subtitle,
  showZoneFilters = true,
  // Borrar (solo Mis rutas): la ruta propia se borra del teléfono.
  onDelete,
  // Guardar (N8, Populares/Comunidad): copia la ruta en Mis rutas.
  onSave,
  isSaved,
}: {
  selectedId: string | null
  onSelect: (route: RecommendedRoute) => void
  onRun: (route: RecommendedRoute) => void
  userZone?: string
  /** Ubicación actual del usuario, si ya se conoce (GPS). */
  userPosition?: RoutePoint | null
  /** Pide la ubicación actual (botón "Mostrar las más cercanas a mí"). */
  onRequestLocation?: () => void
  locState?: RouteLocState
  compact?: boolean
  routes?: RecommendedRoute[]
  title?: string
  subtitle?: string
  showZoneFilters?: boolean
  onDelete?: (route: RecommendedRoute) => void
  onSave?: (route: RecommendedRoute) => void
  /** ¿Esta ruta ya está guardada en Mis rutas? */
  isSaved?: (route: RecommendedRoute) => boolean
}) {
  const [filter, setFilter] = useState<Filter>('cerca')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<Sort>('todas')
  // Aviso de ruta lejana: la primera vez que se toca «Recorrer» en
  // una ruta que empieza a más de 5 km, se pide confirmación.
  const [pendingRunId, setPendingRunId] = useState<string | null>(null)
  const base = routes ?? RECOMMENDED_ROUTES
  const byZone = userZone ? routesSortedByZone(userZone) : base
  // routesSortedByZone trabaja sobre el catálogo (RECOMMENDED_ROUTES):
  // con lista propia (Comunidad/Mis rutas) no se usa — esas pestañas
  // van con showZoneFilters=false y `visible` sale de `base` tal cual.
  const mine = userZone ? byZone.filter((r) => r.zone === userZone) : []
  let visible: RecommendedRoute[]
  if (!showZoneFilters) visible = [...base]
  else if (filter === 'cerca') visible = userZone ? byZone : [...base]
  else if (filter === 'isla') visible = base.filter((r) => r.zone === 'Isla Mujeres')
  else if (filter === 'cancun') visible = base.filter((r) => r.zone === 'Cancún centro' || r.zone === 'Zona Hotelera')
  else visible = [...base]
  // Buscador: nombre, zona o autor.
  const q = query.trim().toLowerCase()
  if (q) {
    visible = visible.filter((r) =>
      r.name.toLowerCase().includes(q) || r.zone.toLowerCase().includes(q) || (r.authorName ?? '').toLowerCase().includes(q))
  }
  // Orden: «Todas» mantiene el orden original (popularidad); el
  // resto ordena de menor a mayor. «Distancia» es la distancia al
  // INICIO de la ruta (no su longitud): con ubicación usa
  // routesSortedByDistance para el catálogo y distancia al inicio
  // para las listas propias; sin ubicación no ordena y se avisa.
  if (sort === 'longitud') visible = [...visible].sort((a, b) => routeDistanceKm(a) - routeDistanceKm(b))
  else if (sort === 'desnivel') visible = [...visible].sort((a, b) =>
    (a.elevationUnknown ? Number.POSITIVE_INFINITY : a.elevationGainM) - (b.elevationUnknown ? Number.POSITIVE_INFINITY : b.elevationGainM))
  else if (sort === 'dificultad') visible = [...visible].sort((a, b) => (DIFFICULTY_RANK[a.difficulty] ?? 99) - (DIFFICULTY_RANK[b.difficulty] ?? 99))
  else if (sort === 'distancia' && userPosition) {
    if (!routes) {
      const rank = new Map(routesSortedByDistance(userPosition).map((r, i) => [r.id, i]))
      visible = [...visible].sort((a, b) => (rank.get(a.id) ?? 99) - (rank.get(b.id) ?? 99))
    } else {
      visible = [...visible].sort((a, b) => distanceToRouteStartKm(userPosition, a) - distanceToRouteStartKm(userPosition, b))
    }
  }

  // ¿El orden activo es de verdad por distancia al inicio? Solo
  // entonces los textos pueden decirlo (Menor 1: los dos textos
  // viejos lo afirmaban con cualquier orden o filtro).
  const orderedByDistance = !!userPosition && sort === 'distancia'
  // Sufijo honesto del título según el orden activo.
  // Con sort==='todas' orderedByDistance siempre es falso (exige
  // sort==='distancia'), así que aquí no hay rama por distancia.
  const orderSuffix = sort === 'todas'
    ? showZoneFilters && mine.length > 0 && filter === 'cerca'
      ? ` · Cerca de ti en ${userZone} (${mine.length})`
      : ''
    : ` · Ordenadas por ${SORT_LABEL[sort]}`

  /** «Recorrer esta ruta»: si el inicio queda a más de 5 km, avisar
   *  primero (inline, sin modal); el segundo toque confirma. */
  function runRoute(r: RecommendedRoute): void {
    const distKm = userPosition ? distanceToRouteStartKm(userPosition, r) : null
    if (distKm !== null && distKm > 5 && pendingRunId !== r.id) {
      setPendingRunId(r.id)
      return
    }
    setPendingRunId(null)
    onRun(r)
  }

  const chips: { id: Filter; label: string }[] = [
    { id: 'cerca', label: userPosition ? '📍 Más cercanas a ti' : userZone ? `📍 Cerca de mí (${userZone})` : '📍 Cerca de mí' },
    { id: 'isla', label: '🏝️ Isla Mujeres' },
    { id: 'cancun', label: '🌴 Cancún' },
    { id: 'todas', label: 'Todas' },
  ]

  return (
    <div className="space-y-2">
      {!compact && (
        <>
          <p className="text-sm font-bold text-base-content">
            {title ?? '🏃 Rutas recomendadas para correr'}
            {orderSuffix}
          </p>
          <p className="text-xs text-base-content/60">{subtitle ?? 'Toca una ruta para verla en el mapa. Las distancias son aproximadas, calculadas del trazado. El marcador 🧍 en el mapa eres tú.'}</p>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="🔍 Buscar ruta, zona o persona…"
            aria-label="Buscar ruta"
            className="input input-bordered w-full rounded-full"
          />
          <div className="flex flex-wrap gap-1.5" aria-label="Ordenar rutas">
            {([
              ['todas', 'Todas'],
              ['longitud', 'Longitud'],
              ['desnivel', 'Desnivel'],
              ['dificultad', 'Dificultad'],
              ['distancia', 'Distancia'],
            ] as const).map(([id, label]) => (
              <ChipToggle key={id} size="sm" selected={sort === id} onClick={() => setSort(id)}>
                {label}
              </ChipToggle>
            ))}
          </div>
          {sort === 'distancia' && !userPosition && (
            <p className="text-xs font-semibold text-base-content/70">Ordenar por distancia necesita tu ubicación: toca «Mostrar las más cercanas a mí».</p>
          )}
        </>
      )}
      {!userPosition && onRequestLocation && (
        <div className="space-y-1">
          <PulsoBtn
            variant="coral"
            className="w-full"
            onClick={onRequestLocation}
            disabled={locState === 'loading'}
          >
            {locState === 'loading' ? '📍 Buscando tu ubicación…' : '📍 Mostrar las más cercanas a mí'}
          </PulsoBtn>
          {locState === 'denied' && (
            <p role="alert" className="alert alert-warning rounded-3xl px-3 py-2 text-xs shadow-md">Sin permiso de ubicación: las rutas se ordenan por tu zona. Activa la ubicación en Ajustes → PULSO → Permisos → Ubicación y vuelve a intentarlo.</p>
          )}
          {locState === 'unavailable' && (
            <p role="alert" className="alert alert-warning rounded-3xl px-3 py-2 text-xs shadow-md">No se pudo tomar tu ubicación en este teléfono. Las rutas se ordenan por tu zona.</p>
          )}
        </div>
      )}
      {userPosition && !compact && (
        <p className="alert alert-info rounded-3xl px-3 py-2 text-xs font-semibold shadow-md">
          {orderedByDistance
            ? '🧍 Estás aquí: las rutas están ordenadas del inicio más cercano al más lejano. Toca una para ver en el mapa qué tan lejos te queda el inicio.'
            : `🧍 Estás aquí: las rutas están ordenadas por ${SORT_LABEL[sort as Exclude<Sort, 'todas'>] ?? 'popularidad'}; la distancia al inicio de cada ruta se ve en su tarjeta.`}
        </p>
      )}
      {showZoneFilters && (
        <div className="flex flex-wrap gap-1.5">
          {chips.map((c) => (
            <ChipToggle key={c.id} size="sm" selected={filter === c.id} onClick={() => setFilter(c.id)}>
              {c.label}
            </ChipToggle>
          ))}
        </div>
      )}
      {visible.length === 0 && (
        <p className="rounded-xl bg-base-200 p-3 text-center text-sm text-base-content/70">No hay rutas en esta zona todavía.</p>
      )}
      {visible.map((r) => {
        const selected = selectedId === r.id
        const distKm = userPosition ? distanceToRouteStartKm(userPosition, r) : null
        if (compact) {
          return (
            <div key={r.id}>
              <button className="w-full text-left" onClick={() => onSelect(r)}>
                <div className={`flex items-center gap-2 rounded-xl bg-base-100 px-3 py-2.5 shadow-sm ${selected ? 'ring-2 ring-pulso' : ''}`}>
                  <span className="min-w-0 flex-1 truncate text-sm font-bold text-base-content">{r.name}</span>
                  {distKm !== null && <span className="shrink-0 text-[11px] font-semibold text-base-content/70">🧍 {distKm.toFixed(1)} km</span>}
                  <span className="shrink-0 text-[11px] font-semibold text-base-content/60">~{routeDistanceKm(r).toFixed(1)} km</span>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${DIFFICULTY_COLOR[r.difficulty]}`}>{r.difficulty}</span>
                </div>
              </button>
              {selected && (
                <>
                  <PulsoBtn variant="coral" size="lg" className="mt-2 w-full" onClick={() => runRoute(r)}>
                    ▶ Recorrer esta ruta
                  </PulsoBtn>
                  {pendingRunId === r.id && userPosition && (
                    <div role="alert" className="alert alert-warning mt-2 rounded-2xl px-3 py-2 text-xs shadow-md">
                      <p>Esta ruta empieza a {distanceToRouteStartKm(userPosition, r).toFixed(1)} km de ti. ¿Usarla de todos modos?</p>
                      <div className="mt-2 flex gap-2">
                        <button type="button" className="btn btn-sm btn-primary flex-1" onClick={() => runRoute(r)}>Usar ruta</button>
                        <button type="button" className="btn btn-sm flex-1" onClick={() => setPendingRunId(null)}>Cancelar</button>
                      </div>
                    </div>
                  )}
                  {onSave && (
                    isSaved?.(r) ? (
                      <p className="mt-2 text-center text-xs font-bold text-teal-dark">✓ Guardada en Mis rutas</p>
                    ) : (
                      <button type="button" className="mt-2 w-full py-1 text-sm font-bold text-base-content underline" onClick={() => onSave(r)}>💾 Guardar en Mis rutas</button>
                    )
                  )}
                  {onDelete && (
                    <button type="button" className="mt-2 w-full py-1 text-sm font-bold text-error underline" onClick={() => onDelete(r)}>Borrar mi ruta</button>
                  )}
                </>
              )}
            </div>
          )
        }
        return (
          <PulsoCard key={r.id} className={selected ? 'ring-2 ring-pulso' : ''}>
            <button className="w-full text-left" onClick={() => onSelect(r)}>
              <div className="flex items-start justify-between gap-2">
                <p className="text-base font-bold">{r.name}</p>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-bold ${DIFFICULTY_COLOR[r.difficulty]}`}>{r.difficulty}</span>
              </div>
              {r.authorName && <p className="text-xs font-semibold text-base-content/60">Compartida por {r.authorName}</p>}
              <p className="mt-1 text-sm text-base-content/70">{r.blurb}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Tag>📍 {r.zone}</Tag>
                <Tag>~{routeDistanceKm(r).toFixed(1)} km</Tag>
                <Tag>{r.surface}</Tag>
                {r.elevationUnknown ? <Tag>Desnivel —</Tag> : <Tag>Desnivel ~{r.elevationGainM} m</Tag>}
                {distKm !== null && <Tag>🧍 A {distKm.toFixed(1)} km del inicio</Tag>}
                {userZone && r.zone === userZone && !userPosition && <Tag>⭐ Cerca de ti</Tag>}
              </div>
            </button>
            {selected && (
              <>
                <PulsoBtn variant="coral" size="lg" className="mt-3 w-full" onClick={() => runRoute(r)}>
                  ▶ Recorrer esta ruta
                </PulsoBtn>
                {pendingRunId === r.id && userPosition && (
                  <div role="alert" className="alert alert-warning mt-2 rounded-2xl px-3 py-2 text-xs shadow-md">
                    <p>Esta ruta empieza a {distanceToRouteStartKm(userPosition, r).toFixed(1)} km de ti. ¿Usarla de todos modos?</p>
                    <div className="mt-2 flex gap-2">
                      <button type="button" className="btn btn-sm btn-primary flex-1" onClick={() => runRoute(r)}>Usar ruta</button>
                      <button type="button" className="btn btn-sm flex-1" onClick={() => setPendingRunId(null)}>Cancelar</button>
                    </div>
                  </div>
                )}
                {onSave && (
                  isSaved?.(r) ? (
                    <p className="mt-2 text-center text-xs font-bold text-teal-dark">✓ Guardada en Mis rutas</p>
                  ) : (
                    <button type="button" className="mt-2 w-full py-1 text-sm font-bold text-base-content underline" onClick={() => onSave(r)}>💾 Guardar en Mis rutas</button>
                  )
                )}
                {onDelete && (
                  <button type="button" className="mt-2 w-full py-1 text-sm font-bold text-error underline" onClick={() => onDelete(r)}>Borrar mi ruta</button>
                )}
              </>
            )}
          </PulsoCard>
        )
      })}
    </div>
  )
}

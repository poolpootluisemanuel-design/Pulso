import { useEffect, useState, type MutableRefObject } from 'react'
import type { Post, Profile, Workout } from '../lib/types'
import { createPost, logWorkout } from '../lib/store'
import { buildRoutePostText } from '../lib/routeShare'
import { todayISO } from '../lib/utils'
import GpsTracker from './GpsTracker'
import SensorsScreen from './SensorsScreen'
import type { GpsProgress } from './GpsTracker'
import type { RecommendedRoute } from '../lib/routes'
import type { MusicStatus } from './MusicPlayer'
import type { SheetState } from './MapBottomSheet'
import PublishWorkoutCard from './PublishWorkoutCard'
import { ThemeToggle } from './ui'
import type { PublishVisibility } from './PublishWorkoutCard'

export interface TrainActivity { gps: GpsProgress | null; music: MusicStatus | null }

/** Lo que Train expone a App para el botón atrás (T3.1): si hay
 *  sub-vista abierta y cómo cerrarla sin remontar. App lo lee en
 *  cada pulsación desde este ref. */
export interface TrainBackHandle {
  /** Tarjeta de publicar abierta (tras guardar GPS). */
  hasSubview: boolean
  /** Cierra la tarjeta de publicar; Luis se queda en Entrenar. */
  closeSubview: () => void
}

/** Entrenar (decisión dashboard #2, spec
 *  docs/spec-entrenar-limpio-brujula.md): solo mapa + grabar. El
 *  mapa y los controles de GPS viven en GpsTracker; Train pone el
 *  tema claro/oscuro, el estado de la hoja y, dentro de la hoja,
 *  solo la tarjeta de publicar tras guardar GPS. Entrenador IA,
 *  registro manual, historial e importar se mudaron a Perfil ›
 *  Entrenamiento (TrainingSections); los totales ya viven en
 *  Perfil › «Mis números», no se duplican aquí. El mini
 *  reproductor NO se copia aquí: sigue en el dock de App.tsx,
 *  como siempre. */
export default function Train({ profile, workouts, onRefresh, onActivity, guideRoute, onGuideDone, backButtonRef, onSavedGoHome, onGoProfile, onDrawRoute, dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void; profile: Profile; workouts: Workout[]; posts: Post[]; onRefresh: () => void; onActivity?: (a: TrainActivity) => void; guideRoute?: RecommendedRoute | null; onGuideDone?: () => void; backButtonRef?: MutableRefObject<TrainBackHandle | null>; /** A4: al confirmar/cerrar la tarjeta de publicar tras guardar, ir a Inicio (App lo cablea a goTab('inicio')). */ onSavedGoHome?: () => void; /** «Registrar manual» va a Perfil › Entrenamiento (App lo cablea a Más › Perfil). */ onGoProfile?: () => void; /** «Dibujar ruta» lleva a Más › Explorar › Rutas, donde vive el dibujo. */ onDrawRoute?: () => void }) {
  // Etapa 0: tema global de App (claro/oscuro para toda la app);
  // Entrenar ya no es isla ni guarda su propio tema.

  // Hoja inferior: contraída (~76 px) / media (42%) / expandida
  // (85%). Empieza en media para que se vean los controles de
  // grabación. Al guardar un GPS se expande sola para mostrar la
  // tarjeta de publicar; "Recorrer esta ruta" la deja en media.
  const [sheet, setSheet] = useState<SheetState>('medium')
  useEffect(() => {
    if (guideRoute) setSheet('medium')
  }, [guideRoute])
  const [gps, setGps] = useState<GpsProgress | null>(null)

  // La música ya no vive aquí: el reproductor está montado en App.tsx
  // y se ve abajo en esta misma pantalla (o como mini-barra en las
  // demás pestañas), así que al cambiar de pestaña no se corta.
  useEffect(() => {
    onActivity?.({ gps, music: null })
  }, [gps, onActivity])
  const [err, setErr] = useState('')
  // Pantalla Sensores (BLE + relojes), a pantalla completa: se abre
  // desde el encabezado de la hoja, junto al tema.
  const [showSensors, setShowSensors] = useState(false)
  // Tarjeta de publicar (el entrenamiento recién guardado con GPS).
  const [toPublish, setToPublish] = useState<Workout | null>(null)
  // Overlay de GpsTracker abierto (cuenta atrás o celebración,
  // spec 2026-12-27): su función de cierre, o null. El botón
  // atrás lo cierra/cancela antes que la tarjeta de publicar.
  const [gpsOverlayClose, setGpsOverlayClose] = useState<(() => void) | null>(null)
  // Botón atrás (T3.1): avisar a App si la tarjeta de publicar está
  // abierta y exponer cómo cerrarla sin remontar.
  useEffect(() => {
    if (!backButtonRef) return
    backButtonRef.current = {
      hasSubview: toPublish !== null || gpsOverlayClose !== null,
      closeSubview: () => { if (gpsOverlayClose) gpsOverlayClose(); else setToPublish(null) },
    }
    return () => { backButtonRef.current = null }
  }, [toPublish, gpsOverlayClose, backButtonRef])
  useEffect(() => {
    if (toPublish) setSheet('expanded')
  }, [toPublish])

  // Interruptor de tema global (etapa 0): mismo estado de App que
  // la cabecera, un solo botón de icono compacto en el encabezado
  // de la hoja. Alterna claro/oscuro de TODA la app y persiste la
  // elección; ya no hay tema isla de Entrenar.
  const themeToggle = <ThemeToggle dark={dark} onToggle={onToggleTheme} />

  // Junto a él va «Sensores» (BLE + relojes, pantalla completa),
  // también compacto de icono: el pulso en vivo de la banda se ve
  // como 4ª estadística mientras grabas.
  const headerActions = (
    <span className="flex shrink-0 items-center gap-1.5">
      <button type="button" onClick={() => setShowSensors(true)}
        className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-base-200 text-base font-bold text-base-content select-none"
        aria-label="Abrir sensores Bluetooth"
        title="Sensores">
        <span aria-hidden="true">⌁</span>
      </button>
      {themeToggle}
    </span>
  )

  return (
    <div>
      <GpsTracker
        profile={profile}
        onProgress={setGps}
        // "Registrar manual" ya no expande la hoja: va a Perfil ›
        // Entrenamiento (onShowManual). onCancel queda como
        // respaldo si no hay destino de perfil.
        onCancel={() => setSheet('expanded')}
        onShowManual={onGoProfile}
        onDrawRoute={onDrawRoute}
        guide={guideRoute}
        onClearGuide={() => onGuideDone?.()}
        sheetState={sheet}
        onSheetStateChange={setSheet}
        headerActions={headerActions}
        onOverlayChange={(close) => setGpsOverlayClose(() => close)}
        onSave={async (r) => {
          setErr('')
          try {
            const saved = await logWorkout({ profile_id: profile.id, sport: r.sport, date: todayISO(), duration_min: r.durationMin, distance_km: r.distanceKm, steps: r.steps, notes: `Ruta GPS · ${r.route.length} puntos${r.penalizedKm > 0 ? ` · ${r.penalizedKm.toFixed(2)} km penalizados en azul` : ''}`, route: r.route })
            setToPublish(saved)
            onGuideDone?.()
            onRefresh()
          } catch (e2) {
            // Error visible en la hoja y se relanza para que
            // GpsTracker no celebre un guardado que no fue.
            setErr(e2 instanceof Error ? e2.message : 'No se pudo guardar el entrenamiento.')
            setSheet('expanded')
            throw e2
          }
        }}
      >
        {/* Tarjeta de publicar: al guardar un GPS aparece arriba de
            la hoja, expandida. Es la única sección que queda en
            Entrenar; el resto vive en Perfil › Entrenamiento. */}
        {err && <p className="alert alert-error py-2 text-sm">{err}</p>}
        {toPublish && (
          <PublishWorkoutCard
            workout={toPublish}
            onPublish={async (note, visibility: PublishVisibility) => {
              setErr('')
              try {
                if (visibility === 'comunidad') {
                  await createPost(profile.id, profile.name, buildRoutePostText(toPublish, note))
                }
              } catch (e2) {
                setErr(e2 instanceof Error ? e2.message : 'No se pudo publicar.')
                return
              }
              setToPublish(null)
              onRefresh()
              // A4: tras publicar (o cerrar la tarjeta), ir a Inicio
              // para que la actividad nueva se vea en el feed y el
              // contador de entrenamientos suba.
              onSavedGoHome?.()
            }}
            onClose={() => { setToPublish(null); onRefresh(); onSavedGoHome?.() }}
          />
        )}
      </GpsTracker>
      {showSensors && (
        <SensorsScreen profile={profile} workouts={workouts} onRefresh={onRefresh} onClose={() => setShowSensors(false)} />
      )}
    </div>
  )
}

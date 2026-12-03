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
export default function Train({ profile, workouts, onRefresh, onActivity, guideRoute, onGuideDone, backButtonRef, onSavedGoHome, onGoProfile }: { profile: Profile; workouts: Workout[]; posts: Post[]; onRefresh: () => void; onActivity?: (a: TrainActivity) => void; guideRoute?: RecommendedRoute | null; onGuideDone?: () => void; backButtonRef?: MutableRefObject<TrainBackHandle | null>; /** A4: al confirmar/cerrar la tarjeta de publicar tras guardar, ir a Inicio (App lo cablea a goTab('inicio')). */ onSavedGoHome?: () => void; /** «Registrar manual» va a Perfil › Entrenamiento (App lo cablea a goTab('perfil')). */ onGoProfile?: () => void }) {
  // Tema claro / oscuro SOLO en Entrenar (decisión aprobada): se
  // guarda en localStorage y se aplica con data-theme en la raíz de
  // esta pantalla; los temas "pulso" / "pulso-dark" viven en
  // src/index.css (copiados de la maqueta). Sin valor guardado,
  // se sigue el sistema.
  const [dark, setDark] = useState(() => {
    try {
      const saved = localStorage.getItem('pulso_entrenar_theme')
      if (saved) return saved === 'dark'
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
    } catch { return false }
  })
  useEffect(() => {
    try { localStorage.setItem('pulso_entrenar_theme', dark ? 'dark' : 'light') } catch { /* noop */ }
  }, [dark])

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
  // Botón atrás (T3.1): avisar a App si la tarjeta de publicar está
  // abierta y exponer cómo cerrarla sin remontar.
  useEffect(() => {
    if (!backButtonRef) return
    backButtonRef.current = {
      hasSubview: toPublish !== null,
      closeSubview: () => { setToPublish(null) },
    }
    return () => { backButtonRef.current = null }
  }, [toPublish, backButtonRef])
  useEffect(() => {
    if (toPublish) setSheet('expanded')
  }, [toPublish])

  // Interruptor de tema (Fase 1, spec §4.2): vive en el encabezado
  // de la hoja inferior (GpsTracker lo recibe como headerActions y
  // lo dibuja en el `header` de la hoja), no en la pastilla flotante
  // del mapa, donde estaba escondido. Compacto: una sola fila con el
  // toggle y las dos etiquetas. Sigue actuando SOLO sobre el
  // contenedor de esta pantalla (data-theme de abajo), nunca sobre
  // la raíz de la app (guarda anti-fuga, spec §6).
  const themeToggle = (
    <label className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-base-200 px-2 py-1 text-base-content select-none">
      <span className="text-[11px] font-bold">Claro</span>
      <input
        type="checkbox"
        className="toggle toggle-primary toggle-sm"
        checked={dark}
        onChange={(e) => setDark(e.target.checked)}
        aria-label="Cambiar a tema oscuro"
      />
      <span className="text-[11px] font-bold">Oscuro</span>
    </label>
  )

  // Junto a él va el botón «Sensores» (BLE + relojes, pantalla
  // completa): el pulso en vivo de la banda se ve como 4ª
  // estadística mientras grabas.
  const headerActions = (
    <span className="flex shrink-0 items-center gap-1.5">
      <button type="button" onClick={() => setShowSensors(true)}
        className="flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-base-200 px-2 py-1 text-[11px] font-bold text-base-content select-none"
        aria-label="Abrir sensores Bluetooth">
        ⌁ Sensores
      </button>
      {themeToggle}
    </span>
  )

  return (
    <div data-theme={dark ? 'pulso-dark' : 'pulso'}>
      <GpsTracker
        profile={profile}
        onProgress={setGps}
        // "Registrar manual" ya no expande la hoja: va a Perfil ›
        // Entrenamiento (onShowManual). onCancel queda como
        // respaldo si no hay destino de perfil.
        onCancel={() => setSheet('expanded')}
        onShowManual={onGoProfile}
        guide={guideRoute}
        onClearGuide={() => onGuideDone?.()}
        sheetState={sheet}
        onSheetStateChange={setSheet}
        headerActions={headerActions}
        onSave={async (r) => {
          const saved = await logWorkout({ profile_id: profile.id, sport: r.sport, date: todayISO(), duration_min: r.durationMin, distance_km: r.distanceKm, steps: r.steps, notes: `Ruta GPS · ${r.route.length} puntos`, route: r.route })
          setToPublish(saved)
          onGuideDone?.()
          onRefresh()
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

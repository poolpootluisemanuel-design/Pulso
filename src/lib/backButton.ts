// Botón atrás nativo de Android (T3, spec §2.B).
//
// Un solo listener de Capacitor App (`@capacitor/app`, 8.1.2) que
// retrocede dentro de la app en este orden, de lo más interno a lo
// más externo:
//
//   1. Hoja del reproductor expandida → se recoge.
//   2. Hoja de chat de sesión abierta → se cierra (Fase 3, spec
//      §3.4: hoja abierta antes que el mapa; Luis se queda en la
//      lista de sesiones, sin remontar).
//   3. Perfil abierto en Buscar, en el feed de Inicio o en la vista
//      previa «Ver como me ven» de Perfil → se cierra (Fase 2/5,
//      spec §3.4: hoja abierta antes que el mapa; Luis se queda en
//      su lista/feed/perfil, sin remontar).
//   4. Hoja de sistema abierta (GuestGate, tutorial, permisos) →
//      se cierra (Fase 5, spec §3.4 enmendado: la hoja abierta,
//      incl. sistema, cierra antes que el mapa; p. ej. un invitado
//      pulsa «Me apunto» desde el mapa inmersivo y atrás cierra
//      primero la hoja).
//   5. Mapa inmersivo abierto → se cierra (se queda en Sesiones
//      o en la lista de Rutas de Explorar).
//   6. Modal de actualización del APK → se descarta ("Después").
//   7. Sub-vista abierta → se cierra: panel de Administración,
//      detalle/publicar de Entrenar, sub-vista de Más (vuelve a
//      su menú, diseño 5 pestañas).
//   8. Pestaña distinta de Inicio → vuelve a Inicio.
//   9. Ya en Inicio sin nada abierto → sale de la app.
//
// Notas de diseño:
//
// - El listener se registra UNA vez y solo en nativo (App.tsx lo
//   protege con `isNative()`): en la web (Vercel) nada cambia y el
//   botón atrás del navegador sigue igual.
// - El listener NO lee el estado del cierre en el que se montó:
//   en cada pulsación lee el estado ACTUAL desde un ref que App
//   actualiza tras cada render (mitigación del riesgo de la spec
//   §8: un estado viejo haría que atrás no respondiera o cerrara
//   lo incorrecto). La decisión es una función pura
//   (`decideBackAction`) para que /tester pueda probarla sin el
//   teléfono.
// - El evento trae `canGoBack` (historial del WebView), pero PULSO
//   es una SPA sin History API: el historial nunca crece, así que
//   se ignora y manda este orden propio.
// - Registrar el listener desactiva el comportamiento por defecto
//   de Android (ver AppPlugin.java del plugin): a partir de aquí
//   salir de la app SOLO se hace con `App.exitApp()`, y solo en
//   la raíz (paso 5). En iOS no hay botón atrás y `exitApp` no
//   existe en web: App.tsx lo llama solo en Android.
import { App } from '@capacitor/app'

type BackTab = 'inicio' | 'sesiones' | 'entrenar' | 'retos' | 'mas'

/** Foto del estado de navegación que el listener lee en cada pulsación. */
export interface BackNavState {
  /** Hoja del reproductor expandida (App la posee). */
  musicExpanded: boolean
  /** Hoja de chat de sesión abierta (avisa SessionsTab, Fase 3). */
  sessionChatOpen: boolean
  /** Mapa inmersivo de Sesiones o de Rutas abierto (avisan
   *  SessionsTab / RoutesTab). */
  mapImmersive: boolean
  /** Hoja "Crea tu cuenta gratis" en modo invitado. */
  guestGate: boolean
  /** Mini tutorial de primer uso visible. */
  showTutorial: boolean
  /** Flujo de permisos de primer uso visible. */
  showPermissions: boolean
  /** Modal de actualización del APK visible (App lo posee). */
  updateOpen: boolean
  /** Vista del Perfil: 'admin' es el panel de Administración. */
  perfilView: 'perfil' | 'admin'
  /** Sub-vista de Más abierta (Comunidad/Explorar/Perfil): atrás
   *  vuelve al menú de Más, no a Inicio (diseño 5 pestañas). */
  masSubviewOpen: boolean
  /** Detalle de entrenamiento o tarjeta de publicar abiertos en
   *  Entrenar (avisa Train). */
  trainSubviewOpen: boolean
  /** Perfil abierto en Comunidad → Buscar, en el feed de Inicio o
   *  en la vista previa «Ver como me ven» de Perfil (avisan Search /
   *  CommunityFeed / ProfileTab). */
  searchProfileOpen: boolean
  /** Pestaña actual. */
  tab: BackTab
  /** Grabación GPS activa en Entrenar (grabando o en pausa). */
  gpsActive: boolean
}

export type BackAction =
  | { type: 'collapse-music' }
  /** Cerrar la hoja de chat de sesión SIN desmontar SessionsTab:
   *  Luis se queda en la lista de sesiones (Fase 3, spec §3.4). */
  | { type: 'close-session-chat' }
  | { type: 'close-map' }
  /** Modal de actualización descartado: igual que "Después". */
  | { type: 'dismiss-update' }
  | { type: 'close-guest-gate' }
  | { type: 'close-tutorial' }
  | { type: 'close-permissions' }
  | { type: 'close-admin' }
  /** Cerrar la sub-vista de Más y volver a su menú. */
  | { type: 'close-mas-subview' }
  /** Cerrar el detalle de un entrenamiento o la tarjeta de publicar
   *  en Entrenar SIN remontar ni salir: App llama al cierre que
   *  Train expone y Luis se queda en Entrenar (el borrador del
   *  registro manual y la hoja no se tocan). */
  | { type: 'close-train-subview' }
  /** Cerrar el perfil abierto en Buscar SIN desmontar Search: Luis
   *  se queda en Buscar con sus filtros intactos. */
  | { type: 'close-search-profile' }
  /** Salir de Entrenar: SOLO remonta Train cuando había grabación
   *  GPS activa (`gpsWasActive === true`), para detener el watch y
   *  dejarla pausada; con el GPS parado NO remonta nada (Train vive
   *  montado y oculto con `hidden`) y un simple `goHome()` conserva
   *  el borrador del registro manual y la hoja tal cual. Si había
   *  grabación activa, GpsTracker la restaura como pausada desde
   *  `pulso_local_gps_in_progress` y se reanuda con Reanudar
   *  (mecanismo actual, sin tocar GPS). */
  | { type: 'leave-train'; gpsWasActive: boolean }
  | { type: 'go-home' }
  | { type: 'exit' }

/** Orden de la spec §3.4 enmendado (Fase 5), como función pura. La
 *  hoja abierta —chat, perfil, sistema— cierra antes que el mapa;
 *  el update queda después del mapa. Las sub-pestañas de Comunidad
 *  (Sesiones / Publicaciones / Buscar) y Explorar (Rutas / Negocios
 *  / Coaches) NO son navegación apilada: no aparecen aquí; atrás
 *  desde una sub-vista de Más vuelve a su menú. */
export function decideBackAction(s: BackNavState): BackAction {
  if (s.musicExpanded) return { type: 'collapse-music' }
  if (s.sessionChatOpen) return { type: 'close-session-chat' }
  if (s.searchProfileOpen) return { type: 'close-search-profile' }
  if (s.guestGate) return { type: 'close-guest-gate' }
  if (s.showTutorial) return { type: 'close-tutorial' }
  if (s.showPermissions) return { type: 'close-permissions' }
  if (s.mapImmersive) return { type: 'close-map' }
  if (s.updateOpen) return { type: 'dismiss-update' }
  if (s.perfilView === 'admin') return { type: 'close-admin' }
  if (s.trainSubviewOpen) return { type: 'close-train-subview' }
  if (s.tab === 'mas' && s.masSubviewOpen) return { type: 'close-mas-subview' }
  if (s.tab === 'entrenar') return { type: 'leave-train', gpsWasActive: s.gpsActive }
  if (s.tab !== 'inicio') return { type: 'go-home' }
  return { type: 'exit' }
}

/**
 * Registra el listener de atrás una sola vez. `getState` se llama
 * en cada pulsación (estado actual, no el del montaje) y `onAction`
 * recibe la acción decidida. Devuelve la limpieza: quita el
 * listener (incluso si el registro aún no había resuelto).
 */
export function registerBackButton(
  getState: () => BackNavState,
  onAction: (action: BackAction) => void,
): () => void {
  let removed = false
  const handlePromise = App.addListener('backButton', () => {
    if (removed) return
    onAction(decideBackAction(getState()))
  })
  void handlePromise.then((h) => {
    if (removed) void h.remove()
  })
  return () => {
    removed = true
    void handlePromise.then((h) => h.remove())
  }
}

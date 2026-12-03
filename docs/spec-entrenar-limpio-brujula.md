# Spec — Entrenar limpio + brújula (decisión dashboard #2)

Fecha: 2026-12-02. Decisión: Luis, «Sí, aplicar» (dashboard-en-vivo, ítem 2,
2026-12-02 22:18 EST). Estado: spec aprobada por la decisión; implementar.
Rama: `feature/entrenar-merge-p1` (misma que la APK #73, HEAD 6d4bea2).
Maqueta contrato: artefacto `entrenar-limpio-y-mapa-con-brujula`
(`~/workspace/ts-spaces/entrenar-limpio-y-mapa-con-brujula/index.html`).
La maqueta es el contrato: lo entregado debe coincidir con ella, incluida
la disposición. Si el código contradice la spec, primero se actualiza la spec.

## Objetivo

Entrenar queda solo con mapa y grabar. Entrenador IA, Registro manual e
Historial salen de Entrenar y se mudan a Perfil, en un grupo
«Entrenamiento». El mapa gana brújula integrada que gira con el rumbo
al grabar y botón de centrar justo debajo de ella.

## Alcance — SÍ

1. **Mudanza a Perfil.** Nuevo componente `src/components/TrainingSections.tsx`
   (extraído de `Train.tsx`, sin reescribir lógica): Entrenador IA
   (`CoachPlan` tal cual), Registro manual (mismo formulario `saveManual`,
   mismos estados/msg/err), Historial (misma lista, detalle, borrar,
   publicar recorrido con `PublishWorkoutCard` + `createPost`, mismo
   `onSavedGoHome`), e Importar entrenamientos (el `<details>` de
   `ImportWorkout` + `ImportWatch`, que hoy cuelga del historial).
   `ProfileTab` lo renderiza en un grupo «Entrenamiento», después de
   «Mis números» (la maqueta lo pone junto al perfil, con sus números).
   `Train.tsx` deja de renderizar esas secciones y deja de importar
   `CoachPlan`, `ImportWorkout`, `ImportWatch`, `PublishWorkoutCard`
   (salvo la tarjeta de publicar tras guardar GPS, que se queda en
   Train), `WorkoutPostCard`, `deleteWorkout`, `logWorkout` del manual,
   etc. La tarjeta de estadísticas totales de Train se elimina: Perfil
   ya tiene «Mis números» con los mismos totales (entrenamientos / km /
   racha); no duplicar números en dos pantallas.
2. **«Ver registro manual» ya no expande la hoja.** Los dos puntos que
   hoy llevan al formulario manual — el botón bajo «Iniciar grabación
   GPS» en `GpsTracker` (`onCancel`) y «Registrar manual» en el overlay
   Elegir — ahora van a Perfil: `Train` recibe `onGoProfile` desde
   `App.tsx` (`goTab('perfil')`) y lo pasa a `GpsTracker` como
   `onShowManual`. Etiqueta: «Registrar manual» (ir a Perfil ›
   Entrenamiento). Nada de formulario manual dentro de Entrenar.
3. **Brújula integrada en `MapView`.** En la columna derecha de
   controles, arriba: botón brújula con aguja «N» que rota con el
   `bearing` real del mapa (suscribirse al evento `rotate` de MapLibre;
   estado `bearing`). La aguja rota con `rotate(${-bearing}deg)`:
   con bearing 90° el norte apunta a la izquierda de la pantalla, así
   que el signo es negativo (igual que la maqueta, `rotate(-heading)`,
   y que el NavigationControl de MapLibre); con `+bearing` la brújula
   mentiría 180° en el peor caso. Tocar la brújula: vuelve al norte
   (`bearing 0`) y apaga el seguimiento de rumbo. La brújula vive en
   la tarjeta única de controles del mapa (patrón existente; la
   maqueta la dibuja como columna circular separada, pero se traduce
   a la tarjeta para no romper el patrón táctil del mapa) y lleva
   píldora de rumbo con grados y cardinal (p. ej. «N · 0°», como la
   maqueta) para que el rumbo se vea en números, no solo en la aguja.
   Justo debajo, el botón «◎ Ubicación» (centrar, el que ya existe)
   — en ese orden, como la maqueta. El botón «⟳ Girar» se elimina:
   la brújula ocupa su lugar (girar sigue por gesto de dos dedos /
   rotación táctil de MapLibre). Los demás controles (zoom +/−, 2D/3D)
   se quedan en el mismo grupo, debajo.
4. **Seguir rumbo al grabar.** `GpsTracker` calcula el rumbo GPS del
   trazo: bearing entre los dos últimos puntos aceptados, solo si el
   desplazamiento es ≥ 10 m (evita jitter parado). Lo pasa a `MapView`
   como `heading` (grados, null sin rumbo). `MapView` recibe
   `followHeading` (true solo grabando/en pausa y con rumbo válido):
   cuando cambia el rumbo > 10° respecto al bearing actual, `easeTo`
   con el nuevo bearing sin tocar pitch/zoom/centro. Al pausar o
   terminar, el seguimiento se apaga y el bearing queda como esté.
   Sin rumbo (parado, GPS sin fix) la brújula solo refleja el bearing
   del mapa, no inventa dirección.
5. **Números en un solo lugar: ya existe, no se toca.** `GpsTracker`
   ya cumple la maqueta: hoja contraída → tarjeta flotando sobre el
   mapa; media/expandida → dentro de la hoja. Verificarlo en la
   revisión, no reimplementarlo.

## Alcance — NO (fuera de esta APK, sin aprobación separada)

- Sensores Bluetooth reales / «Añadir un sensor» (la maqueta lo simula;
  no existe integración Bluetooth en PULSO; es trabajo nativo aparte).
- Explorar rutas: crear ruta dibujando en el mapa y pregunta de compartir
  al guardar (la maqueta lo muestra; «Recorrer esta ruta» con guía teal
  YA existe y no se toca).
- Detección/aviso de ahorro de energía (PULSO no detecta si sigue
  activado; solo se puede enlazar a ajustes, fuera de alcance).
- Nada de música, GPS, Supabase, sesiones, Capgo ni firma. La lógica
  de grabación (B1, pausa automática, cambio de deporte en vivo,
  `sportRef`) no se toca.

## Aceptación

- `npm run build` exit 0, sin errores TS (`noUnusedLocals` activo).
- Entrenar: solo mapa + hoja de grabar (Elegir a pantalla completa,
  vista previa, grabando, resumen/guardar). Sin Entrenador IA, sin
  registro manual, sin historial, sin importar, sin totales.
- Perfil › Entrenamiento: las tres secciones + importar, con la misma
  función que antes (crear plan, marcar tareas, registrar manual,
  ver/borrar/publicar historial, importar GPX/TCX/reloj).
- Brújula: aguja rota con el bearing; tocarla vuelve al norte;
  «Ubicación» justo debajo; sin botón «Girar».
- Grabando con rumbo: el mapa gira siguiendo el rumbo GPS; parado, no
  gira solo. Al tocar la brújula, deja de seguir.
- Diff solo en: `src/components/TrainingSections.tsx` (nuevo),
  `Train.tsx`, `ProfileTab.tsx`, `App.tsx` (solo cablear `onGoProfile`),
  `GpsTracker.tsx` (rumbo + `onShowManual`), `MapView.tsx` (brújula +
  `heading`/`followHeading`) + esta spec y el plan.
- APK nueva: misma firma (huella CC:57:FB:6A…5B:73), se instala encima
  de la #73 sin desinstalar, no debuggable, 0 YouTube, 0 CapacitorUpdater.

## Riesgos

- R1 — La tarjeta de publicar vive en dos sitios (tras guardar GPS en
  Train; desde el historial en TrainingSections): duplicación pequeña
  y deliberada para no acoplar Train con Perfil. Si se unifica mal, se
  rompe el flujo de guardar GPS. Mitigación: no unificar en este lote.
- R2 — El rumbo por trazo con GPS impreciso puede girar el mapa a
  saltos. Mitigación: umbral 10 m + cambio mínimo 10°.
- R3 — `ProfileTab` crece: el grupo Entrenamiento es largo. Aceptado:
  la maqueta lo pone así; Perfil ya hace scroll.

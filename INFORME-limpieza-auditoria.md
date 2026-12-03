# INFORME — Limpieza + Auditoría de seguridad y calidad de PULSO

**Fecha:** 2026-12-01
**Estado:** AUDITORÍA Y LIMPIEZA COMPLETADAS Y VERIFICADAS. Sin push, sin APK.
**Base:** worktree `~/workspace/pulso-entrenar-merge`, rama local `feature/entrenar-merge-p1`.
**HEAD antes:** `ff079a4` (arreglo ▲). **HEAD después:** `5dab9c3` (limpieza H5+B2+B7).
**Verificación:** /tester **PASS**, /auditor **APRUEBA CON NOTAS** (sin bloqueantes).
**Alcance del diff:** 41 archivos, **+153/−454**, 5 commits locales.

Luis aprobó: «Sí, limpia que quede un solo proyecto y código final» y pidió «un análisis en el proyecto intentando buscar vulnerabilidades, fallas o errores e información flotante sin utilizar, con tal de hacer la aplicación más robusta y escalable».

---

## 1. Resumen ejecutivo

- **El código de YouTube quedó totalmente eliminado.** El cierre del 2026-11-30 borró el resolver/proxy; esta limpieza quitó la infraestructura muerta que quedaba (cadena diagnóstica P1.6/P1.7, `getLastPlayerHttp`, `getMusicPref`/`saveMusicPref`, comentarios obsoletos). Grep final: 0 referencias a `getLastPlayerHttp`, `LastPlayerHttp`, `shortHash`, `IPV4_ONLY_DNS`, `getMusicPref`, `saveMusicPref`, `VITE_EXTRACTOR_KEY` en todo el repo.
- **Hallazgo grave (H1, ALTA): el APK que se distribuye es un build DEBUG (`debuggable=true`).** No se corrigió en esta limpieza porque cambia cómo se compila el APK — queda como decisión pendiente antes del próximo APK (ver §6).
- **Dos fallas de robustez corregidas:** carga inicial todo-o-nada (H1 del tester) y duplicados por doble toque (H2 del tester).
- **VPS limpio:** `server.js` del extractor restaurado sin el middleware de diagnóstico, archivo de cookies borrado, servicio respondiendo 200. El servidor de Live Updates no se tocó.
- **Quedó un solo proyecto:** la app principal es `~/workspace/pulso-entrenar-merge` (interfaz completa + música solo-local + arreglo ▲). Los worktrees obsoletos están identificados en §5, sin borrar todavía.
- **El canal Capgo Live Updates NO se pudo auditar en este worktree** (no vive aquí) — requiere auditoría aparte en el worktree de Capgo (ver §6).

---

## 2. Vulnerabilidades encontradas

### 2.1 Alta

| # | Hallazgo | Archivo:línea | Estado |
|---|---|---|---|
| H1 | **El APK distribuido es un build DEBUG (`debuggable=true`).** `.github/workflows/build-apk.yml:75` compila `assembleDebug`; `android/app/build.gradle` no fija `debuggable false` en debug. Un APK debuggable permite, con depuración USB activada, `run-as com.pulso.app` y leer los datos de la app: tokens de sesión, hashes de contraseña locales y rutas GPS guardadas. Agrava todos los hallazgos de almacenamiento local. | `.github/workflows/build-apk.yml:75`, `android/app/build.gradle` | **PENDIENTE — debe corregirse antes del próximo APK.** Opción que no rompe «instala encima»: compilar `release` firmando con el mismo keystore fijo (misma huella, mismo certificado) o añadir `debuggable false` al buildType debug. No cambiar de keystore. |

### 2.2 Media

| # | Hallazgo | Archivo:línea | Estado |
|---|---|---|---|
| H2 | Contraseñas del modo local: SHA-256 sin sal, en localStorage, mínimo 6 caracteres (`passwordHash` en `store.ts:35,466,543,567`; hash en `utils.ts:146`; mínimo 6 en `store.ts:419,534` y `Auth.tsx:124,154`). SHA-256 rápido y sin sal → diccionario/rainbow trivial si alguien extrae el localStorage (ver H1). Solo afecta al modo local/demo sin Supabase; en modo Supabase manda Supabase Auth. | `src/lib/store.ts`, `src/lib/utils.ts:146`, `src/components/Auth.tsx` | Puede esperar (modo demo, solo en el teléfono). Recomendado: subir el mínimo a 12 y añadir sal por usuario cuando se toque auth local. |
| H3 | Reset de contraseña local sin ninguna verificación (`resetPassword` solo marca el correo en localStorage, `store.ts:507-530`; `setNewPasswordLocal` solo exige esa marca, `:532-549`). Cualquiera con acceso al teléfono puede cambiar la contraseña de cualquier cuenta local con solo conocer el correo. Solo modo demo local. | `src/lib/store.ts:507-549` | Puede esperar. |
| H4 | `apkUrl` del `version.json` remoto se abre sin validar esquema ni host (`appUpdate.ts:37-61` → `UpdatePrompt.tsx:54` → `openExternalUrl`, `openExternal.ts:15-24`). Si la rama `main` del repo se compromete, el JSON puede apuntar a un APK arbitrario. Mitigante real: Android no instala encima un APK con firma distinta sin desinstalar antes. | `src/lib/appUpdate.ts`, `src/components/UpdatePrompt.tsx:54`, `src/lib/openExternal.ts:15-24` | Puede esperar. Fix: validar que `apkUrl` sea `https:` y de un host permitido antes de mostrar el modal. El comentario de `appUpdate.ts:7-9` estaba desactualizado y se corrigió en esta limpieza (A4). |
| H5 | La llave del extractor seguía cableada en CI aunque el código ya no la usa (`.github/workflows/build-apk.yml:33`, `VITE_EXTRACTOR_KEY`). Verificado: 0 referencias en `src/`, `android/`, `vite.config.ts` y 0 en `dist/` — Vite no la incrusta porque nada la lee. No había fuga en el APK, pero el secreto seguía vivo en GitHub y en el VPS, y ya se filtró una vez en una salida de herramienta. | `.github/workflows/build-apk.yml:33` | **CORREGIDO parcialmente:** la línea se borró del workflow en esta limpieza (commit `5dab9c3`). **PENDIENTE: rotar/revocar la llave en el VPS** (decisión aparte). |

### 2.3 Baja

| # | Hallazgo | Archivo:línea | Estado |
|---|---|---|---|
| H6 | Cookie de sesión sin flag `Secure` (`store.ts:339`, `max-age=31536000`, 1 año; el token vive duplicado en localStorage, `store.ts:338`). En Capacitor el origen es `https://localhost` y en web es Vercel HTTPS, pero sin `Secure` la cookie podría viajar por HTTP si alguna vez hay contexto no-TLS. | `src/lib/store.ts:338-339` | Puede esperar. Fix: añadir `; Secure` y acortar `max-age`. |
| H7 | Infraestructura muerta de YouTube en `PulsoAudioPlugin.java` (interceptor P1.6, DNS solo-IPv4 P1.7, `PLAYER_HTTP`). No era vulnerabilidad activa (el audio local no pasa por OkHttp), pero era superficie muerta y el interceptor seguía observando tráfico del reproductor. | `android/app/src/main/java/com/pulso/app/PulsoAudioPlugin.java` | **CORREGIDO en esta limpieza** (A1): se borró la cadena diagnóstica completa. Queda `PLAYER_HTTP` (ver §4.2, B1). |
| H8 | Sin cabecera Content-Security-Policy en el despliegue web (`vercel.json` define `Cache-Control` y `Service-Worker-Allowed`, pero no CSP ni `X-Content-Type-Options` / `X-Frame-Options`). No hay XSS hallado, así que es defensa en profundidad, no un agujero abierto. | `vercel.json` | Puede esperar. |
| H9 | Rutas GPS precisas en `localStorage` sin cifrar en modo local (`store.ts:310`, `save('workouts', …)`). Inherente al modo demo; en modo Supabase van a la tabla `workouts` con RLS. Se agrava por H1. | `src/lib/store.ts:310` | Puede esperar; se mitiga en gran parte corrigiendo H1. |

### 2.4 Preexistente conocido (no reabierto)

- `profiles_public` expone `is_admin`/`is_blocked` a anónimos (`store.ts:16-21,381`). Ya documentado en memoria con plan de corrección pendiente de autorización de Luis (ocultación condicionada). No se reabrió.

### 2.5 Falsos positivos verificados (no son problemas)

- `MapView.tsx:100` `innerHTML`: cadena constante estática, sin datos de usuario. No es XSS.
- Contraseña `"android"` en `build.gradle`: contraseña pública por defecto del keystore debug de Android, documentada por Google.
- Supabase anon key: solo por variables de entorno; `.env.example` trae solo placeholders; la anon key es pública por diseño (la protege RLS). `dist/` local no contiene URL de Supabase ni la llave del extractor.
- Transporte: cero `http://` en el código (solo el namespace XML del manifest). Todo HTTPS.
- Android: `allowBackup="false"`, sin `usesCleartextTraffic` ni `networkSecurityConfig` (con `targetSdkVersion = 36` el cleartext está bloqueado por defecto); `MainActivity` exportada solo con `MAIN`/`LAUNCHER`; `FileProvider` y `AudioForegroundService` con `exported="false"`; sin `debuggable` explícito en el manifest (lo hereda del buildType → ver H1). Permisos acordes a funciones reales; no hay cámara, micrófono, contactos ni SMS.
- `DOMParser` en `importFile.ts:148`: parsea GPX/TCX elegidos por el usuario; los valores se renderizan vía React (escapados); sin XXE.
- Sin `eval`/`Function`, sin `dangerouslySetInnerHTML`, sin iframes, sin imports dinámicos de URLs remotas (solo `lazy()` de componentes locales). `randomToken` usa `crypto.getRandomValues`.
- Service worker (`public/sw.js`): cachea solo shell, bundles e imágenes; explícitamente no cachea Supabase ni datos de usuario.

### 2.6 No auditado: canal Capgo Live Updates

No existe `src/lib/liveUpdates.ts`, no hay `@capgo/capacitor-updater` en `package.json`, y `capacitor.config.ts` no tiene `server`, `updateUrl` ni `channelUrl` en este worktree. **El APK de esta rama no recibe código por aire**: no hay nada que verificar de firma/checksum de paquetes ni llave privada en el repo (tampoco hay llave privada de ningún tipo en el repo). La auditoría del canal Capgo (cómo se firman/verifican los paquetes, dónde vive la llave privada, qué pasa si el servidor se compromete) debe hacerse por separado en `~/workspace/pulso-live-updates-worktree` / rama de Capgo.

**Nota de seguridad del canal Capgo (por contexto, no auditado):** la llave privada Capgo existe en `~/workspace/pulso-live-updates/keys/` y copia en `/root/.capgo_key_v2` en el VPS; pendiente la decisión de Luis de dónde respaldarla fuera del VPS y del repo. Quien tenga esa llave puede firmar paquetes que la app aceptaría. El canal `pruebas` es solo para el teléfono de Luis y nada va a producción sin su aprobación.

---

## 3. Fallas y errores encontrados

Build base: **verde** (`tsc -b && vite build`, ~3 s). Única advertencia: chunk principal mayor de 500 kB (`dist/assets/index-*.js` 1,56 MB, gzip 437 kB) — sugerencia de Vite: code-splitting con `import()`; no bloquea, solo afecta el tiempo de primera carga. `oxlint`: 0 errores, 63 warnings preexistentes (la mayoría el patrón intencional de refs para el botón atrás).

Verificado OK (sin hallazgo): ▲ del reproductor (incondicional, nunca navega a Entrenar), botón atrás (orden música → hoja abierta → mapa → update → sub-vista → Inicio → salir), montaje permanente de Train y MusicPlayer, tema oscuro solo en Entrenar, feed de Inicio (Descubrir por defecto, «¡Pulso!» deshabilitado sin contador), guardas de invitado intactas, música solo-local (cola vieja `pulso_yt_queue` se borra al abrir; la caché solo acepta URIs `content://`), offline (espejo local + timeout 5 s), layout inferior (nav 64 px + música 64 px + GPS 52 px), divisiones por cero protegidas.

### 3.1 Corregidos en esta limpieza (bloqueantes antes del APK)

| # | Hallazgo | Archivo:línea | Arreglo |
|---|---|---|---|
| H1 | **Carga inicial todo-o-nada.** En modo con cuenta, las 5 listas van en un solo `Promise.all` sin catch por lista: si UNA falla con error no-de-red (p. ej. RLS en `posts`), se pierden TODAS las listas y sale el banner de error con la app vacía. El camino invitado sí protegía cada lista. | `src/App.tsx:376-392` | Cada lista con su propio `.catch(() => [])`, igual que el invitado (commit `d83648e`). Banner de error intacto. Nota del auditor: los `.catch(() => [])` tragan también errores no-de-red y la lista aparece vacía sin aviso — es la intención declarada en el comentario del código; tenerlo presente. |
| H2 | **Doble toque crea duplicados.** Ninguno de estos botones se deshabilitaba mientras el `await` estaba en vuelo, y cada llamada genera un `uid()` nuevo: doble toque con red lenta → 2 entrenamientos / 2 sesiones / 2 posts. | `GpsTracker.tsx:967` «Guardar entrenamiento», `Train.tsx:129-145,235` registro manual, `SessionsTab.tsx:162-179,284` «Crear sesión», `Community.tsx:96-105,106` «Publicar» | Guarda `saving` + `disabled` en los 4 botones, mismo patrón que ya existía en `CoachPlan.tsx:110`, `ImportWorkout.tsx:150,154`, `ImportWatch.tsx:173` (commit `d83648e`). En `GpsTracker`, `onSave` (Train) ahora acepta `void | Promise<void>`. |

### 3.2 Pueden esperar (siguiente ciclo)

| # | Hallazgo | Archivo:línea |
|---|---|---|
| H3 | `onSave` asíncrono tragado en silencio: el tipo es `(r: GpsResult) => void` y el botón lo llama fire-and-forget. Si `logWorkout` lanza un error no-de-red (RLS, cuenta bloqueada), hay unhandled rejection, ningún mensaje al usuario, y la pantalla se queda en «Resumen» con el botón intacto. Mismo patrón menor en `Train.tsx:256`: «Borrar» hace `await deleteWorkout(w.id); onRefresh()` sin try/catch. | `Train.tsx:151-158`, `GpsTracker.tsx:60,967`, `Train.tsx:256` |
| H4 | Error del reproductor nativo silencioso: el evento `'error'` de ExoPlayer solo hace `setLocalPlaying(false)` — sin mensaje, sin saltar a la siguiente, sin purgar la entrada. **Canción borrada del teléfono** → la caché la sigue listando, al tocarla suena nada y la mini-barra solo dice «En pausa». Es lo más probable que Luis note al probar la música local. Recomendado: mostrar error y ofrecer re-escanear o saltar. Relacionado: `loadDeviceSongs` (`MusicPlayer.tsx:433`) pone `setLocalPlaying(true)` antes de que el reproductor confirme. | `src/components/MusicPlayer.tsx:353-355,433` |
| H5 | Atrás con sub-vista vieja de Entrenar: `trainBackRef` nunca se anula al cambiar de pestaña porque Train jamás se desmonta. Secuencia: abrir un detalle en Entrenar → ir a Inicio → pulsar atrás → cierra una sub-vista invisible en vez de salir; el primer toque parece no hacer nada. La segunda pulsación sí sale. | `src/App.tsx:268`, `src/components/Train.tsx:104-112` |
| H6 | No hay ErrorBoundary en toda la app (grep: 0 resultados). Cualquier throw en render deja la pantalla en blanco hasta recargar/borrar datos. Probabilidad baja con las guardas actuales, pero es el único punto de fragilidad total; un boundary a nivel App con botón Reintentar lo cubriría. | `src/main.tsx:99` |
| H7 | «Entrenamientos» cuenta toda la historia dentro de la tarjeta «Tu semana»: `value: workouts.length` (total) mientras Distancia y Duración son de esta semana (`weekWorkouts`). Visible con cualquier entrenamiento viejo: «Tu semana: 0 km, 12 entrenamientos». Debería ser `weekWorkouts.length`. | `src/components/Home.tsx:139` |
| H8 | `paceMinKm` (`utils.ts:42-48`) y `fmtPace` (`Home.tsx:82`): redondeo puede dar «:60». `Math.round((pace - m) * 60)` con fracción ≥ 0,9917 produce `s = 60` → p. ej. «4:60 min/km». Teórico (requiere ritmo extremo). Mismo bug en los dos sitios y en el resumen de `GpsTracker`. | `src/lib/utils.ts:42-48`, `src/components/Home.tsx:82` |

### 3.3 No son problemas reales

- `MusicPlayer.tsx:409-411`: el cleanup de desmontaje revoca `localTracks` capturado con deps `[]` (siempre el inicial, vacío); las blob URLs se liberan al elegir nuevos archivos (`pickLocalFiles`, `:440`).
- `MusicPlayer.tsx:429-435`: si el plugin devolviera canciones sin URI `content://`, `localOnly` quedaría vacío — teórico, el plugin siempre devuelve `content://`.
- `App.tsx:453`: `syncOutbox().then(...)` sin `.catch` y `checkAppUpdate().then(...)` en `:310` — sin efecto real (capturan internamente).
- Nota del auditor final: `App.tsx:387` — `setWorkouts(await listWorkouts(me.id))` sigue sin catch individual: si falla, aparece el banner `loadError` y no se cargan los workouts. Las 5 listas sí están protegidas. Comportamiento previo, no regresión.

---

## 4. Información flotante eliminada

Commits locales (rama `feature/entrenar-merge-p1`, HEAD `5dab9c3`, build verde tras cada grupo):

| Commit | Grupo | Contenido |
|---|---|---|
| `29ca78c` | A1 | Cadena diagnóstica P1.6/P1.7 |
| `aafa5b6` | A2+A3 | Funciones TS muertas + comentarios YouTube |
| `6b5196f` | A4+A5+A6 | Texto falso actualización, 51 exports internos, tests plantilla |
| `d83648e` | H1+H2 | Carga por lista + anti-doble-toque |
| `5dab9c3` | H5+B2+B7 | Llave extractor en CI + README solo-local |

### 4.1 A1 — Cadena diagnóstica P1.6/P1.7 de YouTube (el grueso)

`PulsoAudioPlugin.java` −141 líneas: fuera `shortHash()`, clase `LastPlayerHttp`, `LAST_PLAYER_HTTP`, interceptor diagnóstico, `IPV4_ONLY_DNS`, `@PluginMethod getLastPlayerHttp`, 9 imports muertos. `audioService.ts`: fuera `getLastPlayerHttp` y los campos `httpCode`/`urlHash` del tipo del evento. `MusicPlayer.tsx`: fuera esos campos del tipo (el handler ya los ignoraba). Comentarios P1.4/P1.5/P1.6/P1.7 reescritos. Grep final: 0 referencias restantes. `PLAYER_HTTP` y `detailedErrorMessage` se conservan (comentarios reescritos, sin «P1.6»).

### 4.2 A2 — Funciones / constantes TS muertas (0 usos reales)

- `store.ts`: `MusicPref`, `getMusicPref`, `saveMusicPref` (+ comentario). Era el sistema de presets de YouTube.
- `challengePrizes.ts`: reescrito — fuera `Prize`, `ChallengePrizeInfo`, `ChallengeWithPrize`, `getChallengePrize`, `getChallengePrizeById`, `listChallengesWithPrizes`, `challengeProgressInWindow`, `challengeCompleted`. Quedan `ChallengeRow`, `challengeProgress`, `isChallengeCompleted` (vivos).
- `coach.ts`: `sportList` (+ import `SPORTS` muerto). `mapStyle.ts`: `YOU_MARKER_COLOR`. `routes.ts`: `routeStartPoint`. `guest.ts`: `GUEST_ACCOUNT_MSG`. `stepCounter.ts`: `hasStepPermission`, `stepCounterAvailable`. `pushNotifications.ts`: `requestPushPermission`, `checkPushPermission`, `getStoredPushToken`.

### 4.3 A3 — Comentarios obsoletos sobre YouTube

Reescritos en `App.tsx:560,689`, `store.ts:62`, `openExternal.ts` (ahora describe su uso real: abrir el APK en `UpdatePrompt`), `AudioForegroundService.java:9-11`, `sw.js:8,67`. Las menciones de YouTube que quedan en `MusicPlayer.tsx` y `README.md:57` son notas históricas intencionales («se quitó YouTube», «sin YouTube») — se dejan.

### 4.4 A4 — Textos visibles FALSOS (corregidos)

`appUpdate.ts:7-9` y `UpdatePrompt.tsx:41`: decían que «cada build lleva una llave debug nueva, así que el APK NO se instala encima: hay que desinstalar la versión anterior primero». Falso desde el keystore fijo (builds 46, 48, 49, 66, 67, 68 se instalan encima sin desinstalar). Ahora dicen que se instala encima sin desinstalar (misma firma).

### 4.5 A5 — Solo sobra el `export` (51 símbolos)

Quitada la palabra `export` de 51 símbolos usados solo dentro de su propio archivo (verificados uno por uno con grep). `decideBackAction` sigue exportado a propósito (para que /tester la pruebe sin teléfono).

### 4.6 A6 — Archivos plantilla sin uso

Borrados `android/app/src/test/java/com/getcapacitor/myapp/ExampleUnitTest.java` y `android/app/src/androidTest/java/com/getcapacitor/myapp/ExampleInstrumentedTest.java` (`assertEquals(4, 2 + 2)`).

### 4.7 No se pudo borrar (revertido, dudoso)

- **B5 — `@types/node` (`package.json:29`):** NO se puede quitar. `tsconfig.node.json` exige `"types": ["node"]` (cubre `vite.config.ts`); sin el paquete `npx tsc -b` falla con `error TS2688: Cannot find type definition file for 'node'`. Revertido; `tsc` verde tras restaurar.
- **B4 — PostCSS/autoprefixer (`postcss.config.js`, `package.json:34-36`):** NO se borró. El CSS resultante cambia: 114.743 → 113.746 bytes. La única diferencia son prefijos obsoletos que autoprefixer añadía y Lightning CSS no: `-o-object-fit`, `-moz-column-gap` y `::-moz-placeholder` (duplicados). Las propiedades estándar sin prefijo quedan en todos los casos, así que en navegadores modernos sería equivalente — pero el criterio era CSS idéntico, así que se revirtió y el build posterior reproduce los hashes originales. Queda como decisión pendiente: si se acepta perder esos prefijos obsoletos, el borrado es trivial.

### 4.8 Dudoso (necesita decisión, no se tocó)

- **B1 — `PLAYER_HTTP` + User-Agent `Mozilla/5.0` (`PulsoAudioPlugin.java:143-147, 283`):** el cliente sigue cableado al `OkHttpDataSource.Factory` de ExoPlayer, pero hoy solo suenan `content://` locales, que `DefaultDataSource` resuelve sin OkHttp — el cliente nunca se ejercita con http. Quitarlo entero implica cambiar `ensurePlayer` a `DefaultDataSource.Factory(ctx)` sin OkHttp. Es seguro en la práctica, pero es un cambio de comportamiento del reproductor, no un borrado de líneas muertas. Recomendación: dejarlo en esta limpieza; quitarlo solo si se decide que ExoPlayer use su pila por defecto.
- **B2 — `detailedErrorMessage` (`PulsoAudioPlugin.java:239-268`):** vivo (su mensaje llega a la web en `onPlayerError`); solo se actualizó su comentario (decía «P1.6»).
- **B3 — Migración `pulso_yt_queue` (`MusicPlayer.tsx:44-46, 197-210`):** código vivo que borra la cola vieja de YouTube al abrir. Es migración de un solo uso; borrarlo es seguro solo cuando ya no quede ningún teléfono con la cola vieja guardada. Mantener por ahora; es inocuo.
- **B6 — `public/version.json` + `APP_BUILD = 24` (`appUpdate.ts:20`):** el `version.json` remoto de `main` sigue en `versionCode: 24` con `apkUrl` del build 24 (enlace viejo). Como `24 > 24` es falso, `checkAppUpdate()` nunca ofrece nada: el mecanismo de aviso de actualización está dormido. Decisión pendiente: subir `APP_BUILD`/`versionCode` a la numeración actual (builds 67/68) con enlace vigente, o retirar el mecanismo (Capgo/Firebase lo sustituyen en parte). No borrar sin esa decisión.
- **B7 — `README.md`:** corregido a música solo-local. `NATIVE.md` y `docs/*.md` son bitácora histórica fechada — se dejan.
- Nota cosmética del auditor final: `src/lib/challengePrizes.ts:10` dice «también null» aludiendo a `getChallengePrize`, ya borrado.

### 4.9 Verificado vivo (para no reabrirlo)

Sin archivos huérfanos en `src/`; sin props que nadie pase; sin imports sin uso (`tsc` + `oxlint` limpios en eso). Todas las dependencias de `package.json` se importan, salvo las dos dudosas de B4/B5. Todo el CSS propio de `index.css` se usa. Sin componentes duplicados. Todos los `@PluginMethod` (salvo `getLastPlayerHttp`, borrado) se llaman desde TS; `MainActivity` registra los 4 plugins vivos. 0 `TODO`/`FIXME`/`XXX`/`HACK` reales en `src/` y `android/`. `sw.js`, `manifest.webmanifest` e iconos vivos y referenciados.

---

## 5. Limpieza en el VPS (extractor)

Completada y verificada (operador de infraestructura, 2026-12-01):

| Verificación | Antes | Después |
|---|---|---|
| Middleware diag en `server.js` | Presente (líneas 148, 153, `[diag-resolve]`) | Ausente (grep = 0) |
| `server.js` vs respaldo | Diferente (11.004 vs 10.594 bytes) | Idéntico (sha256 `b1f71b89…`) |
| `.youtube-cookies.txt` | Existía (5.276 bytes, permisos 600) | No existe (borrado) |
| Health extractor | 200 `{"ok":true}` | 200 `{"ok":true}` |
| Live Updates | 200 «Hello World» | 200 «Hello World» (intacto, sin tocar) |

Detalles: primer intento SSH por Tailscale falló (timeout del proxy); segundo intento conectó. `cp server.js.bak-20261130-diag server.js`; `systemctl restart pulso-extractor` → activo, escuchando en `127.0.0.1:8999`. No se modificó ningún archivo fuera de `/opt/pulso-extractor/`; no se tocó CloudPanel, MercaIslaMX ni nada de Capgo. Quedan en `/opt/pulso-extractor/` los respaldos antiguos (`server.js.bak-*`), incluido `server.js.bak-20261130-cookie`. Sus valores de cookies nunca se leyeron ni se citaron.

**El extractor ya no se usa** (YouTube cerrado). Queda en el VPS por si hace falta, pero sin cookies y sin middleware de diagnóstico.

---

## 6. Qué debe decidir Luis antes del push/APK

1. **H1 (ALTA) — ¿cómo se compila el APK de ahora en adelante?** El APK actual es DEBUG (`debuggable=true`). Opciones: (a) compilar `release` firmando con el mismo keystore fijo (misma huella, se instala encima); (b) añadir `debuggable false` al buildType debug. Sin esto, el próximo APK seguirá siendo debuggable. Es el único hallazgo ALTA.
2. **H5 parcial — ¿rotar/revocar la llave del extractor?** La línea ya se quitó del workflow, pero la llave sigue en el VPS (y en GitHub como secreto). Como el extractor ya no se usa, rotarla/revocarla es de bajo riesgo y cierra el tema del secreto que ya se filtró una vez.
3. **B6 — ¿qué hacer con el aviso de actualización (`version.json` / `APP_BUILD = 24`)?** El mecanismo está dormido (nunca ofrece nada). Opciones: subirlo a la numeración actual (67/68) con enlace vigente, o retirarlo (Capgo lo sustituye en parte).
4. **B4 — ¿borrar PostCSS/autoprefixer aceptando perder prefijos obsoletos?** El CSS cambia solo en `-o-object-fit`, `-moz-column-gap` y `::-moz-placeholder` (duplicados); en navegadores modernos es equivalente.
5. **B1 — ¿quitar `PLAYER_HTTP` y dejar ExoPlayer con su pila por defecto?** Es cambio de comportamiento del reproductor, no borrado de líneas muertas.
6. **Auditoría del canal Capgo (aparte):** el canal de Live Updates no vive en este worktree. Si Luis quiere la auditoría de seguridad del canal (firma/verificación de paquetes, llave privada), hay que hacerla en `~/workspace/pulso-live-updates-worktree` / rama de Capgo. También queda pendiente dónde respaldar la llave privada Capgo fuera del VPS y del repo.

**Lo que NO necesita decidir:** nada de lógica, GPS, Supabase, sesiones ni música — eso no cambió en esta limpieza.

---

## 7. Consolidación — qué quedó obsoleto (sin borrar todavía)

| Elemento | Estado | Recomendación |
|---|---|---|
| `~/workspace/pulso-entrenar-merge` (250 MB) | **El solo proyecto.** Interfaz completa + música solo-local + arreglo ▲ + limpieza. Rama `feature/entrenar-merge-p1`, HEAD `5dab9c3`. | **Conservar.** Es la base. |
| `~/workspace/pulso-separate-routes` (258 MB) | Checkout del repo principal (rama `feature/entrenar-tailwind-daisyui`). | **Conservar.** Es el checkout canónico del repo. |
| `~/workspace/pulso-live-updates-worktree` (245 MB) | **NO obsoleto.** Rama de Capgo; la prueba de aire está en curso con build 50. | **Conservar.** No tocar hasta que termine la prueba de aire. |
| `~/workspace/pulso-phone-resolver-p1` (243 MB) | **Obsoleto.** Código P1.9 del resolver/proxy de YouTube (cerrado). Rama local `feature/phone-resolver-p1`. | **Borrar** cuando Luis lo confirme (el trabajo está superseded; el informe P0 y el spec quedan en los archivos de la meta). |
| `~/workspace/pulso-probe-p0` (52 KB) | **Obsoleto.** Mini app de prueba P0 (Kotlin + OkHttp). Repo en GitHub `pulso-probe-p0`. | **Borrar** (pequeño; el informe P0 queda en los archivos de la meta). |
| `/tmp/pulso-live-updates` | Ya no existe (era `/tmp`, se perdió con reinicio o limpieza). | Nada que hacer. |
| APKs sueltos en `~/workspace/*.apk` (builds 23, 37–45, 46, 48, 49, 50, `pulso-entrenar-tailwind.apk`, `pulso.apk`) | Históricos. Build 50 es el de la prueba de aire en curso (conservar). Builds 46/48 son la Fase 0 cerrada. El resto son intermedios. | **Archivar o borrar** los intermedios viejos (23, 37–45) cuando Luis lo diga; conservar build 50 (aire) y las copias con nombre en sus directorios (`pulso-solo-local-apk/`, `pulso-interfaz-completa-apk/`, `pulso-flecha-apk/`). `yumaplayer-v1.2.0-RC.3-gms-arm64.apk` no es de PULSO — dejarlo. |
| `spec-interfaz-completa.md` / `plan-interfaz-completa.md` (sin trackear, en el worktree) | Spec y plan de la interfaz completa (enmendados). No van al push. | **Conservar** en local como documentación. |
| Este informe (`INFORME-limpieza-auditoria.md`) | Sin trackear, en el worktree. No va al push. | **Conservar** en local como documentación. |

---

## 8. Recomendaciones para robustez y escalabilidad

**Seguridad (por prioridad):**
1. Resolver H1 (APK debug) antes del próximo APK — es el hallazgo que más agrava todos los demás.
2. Rotar/revocar la llave del extractor (H5) y decidir dónde respaldar la llave privada Capgo fuera del VPS y del repo.
3. Auditar el canal Capgo por separado (firma/verificación de paquetes, llave privada, qué pasa si el servidor se compromete).
4. Cuando se toque auth local: mínimo de contraseña 12 + sal por usuario (H2), verificación real en el reset (H3), validar `apkUrl` por esquema/host (H4), añadir `; Secure` y acortar la sesión (H6), añadir CSP en `vercel.json` (H8).
5. Plan pendiente de `profiles_public` (ocultación condicionada de `is_admin`/`is_blocked`) — necesita autorización de Luis.

**Robustez (siguiente ciclo):**
6. H4 del tester (canción borrada → pausa silenciosa): mostrar error y ofrecer re-escanear o saltar — es lo más probable que Luis note.
7. H6 del tester: ErrorBoundary a nivel App con botón Reintentar (único punto de fragilidad total).
8. H5 del tester: anular `trainBackRef` al cambiar de pestaña (atrás con sub-vista vieja de Entrenar).
9. H3 del tester: no tragar errores de `onSave`/`deleteWorkout` en silencio (avisar al usuario).
10. H7/H8 del tester: «Tu semana» debe contar solo la semana (`weekWorkouts.length`); corregir el redondeo de ritmo que puede dar «:60».

**Escalabilidad (estructura):**
11. Code-splitting del bundle principal (1,56 MB, gzip 437 kB): `import()` por pestaña para bajar el tiempo de primera carga.
12. Quitar `PLAYER_HTTP` (B1) y PostCSS (B4) cuando se decida — cada uno es un borrado pequeño y verificado.
13. Decidir el mecanismo de aviso de actualización (B6): subirlo a la numeración actual o retirarlo a favor de Capgo.
14. Mantener la regla: un solo proyecto, una sola rama de trabajo (`feature/entrenar-tailwind-daisyui`), y la limpieza periódica (este informe) tras cada ciclo grande — el «parche tras parche» se evita borrando lo muerto en cuanto se cierra un tema, como se hizo aquí.
15. Cuando se retire la migración `pulso_yt_queue` (B3) y se confirme que ningún teléfono guarda la cola vieja, borrarla — es el último resto de YouTube en la app.

---

## 9. Verificación del trabajo (sistema v2)

| Agente | Resultado |
|---|---|
| /auditor seguridad | 9 hallazgos (1 alta, 4 media, 4 baja) + 8 falsos positivos verificados; Capgo no auditable en este worktree |
| /tester fallas | Build verde; 2 bloqueantes (H1, H2) corregidos; H3–H8 pueden esperar; H9–H11 no son problemas |
| /auditor código muerto | Listas A (confirmado) y B (dudoso); 0 archivos huérfanos; 0 imports sin uso |
| Operador VPS | server.js restaurado, cookies borradas, health 200, Live Updates intacto |
| /programador limpieza | 5 commits (`29ca78c` → `5dab9c3`), 41 archivos +153/−454, build verde tras cada grupo |
| /tester final | **PASS** — build verde, diff en alcance, H1/H2 verificados, greps en 0, sin regresiones |
| /auditor final | **APRUEBA CON NOTAS** — sin bloqueantes; notas N1–N7 (pendientes preexistentes y cosméticos) |

**Caveat:** la compilación Java/Android no se verificó (la tarea prohibía compilar el APK); el diff de `PulsoAudioPlugin.java` es solo borrado de la cadena diagnóstica + comentarios, sin referencias colgantes, así que el riesgo es mínimo y quedará cubierto por la CI del APK al pushear.

**No se hizo push, no se compiló APK, no se descargaron artefactos.** El trabajo queda en local (HEAD `5dab9c3`) a la espera de las decisiones de Luis (§6).

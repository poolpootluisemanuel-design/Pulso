# Plan — Entrenar limpio + brújula (decisión dashboard #2)

Spec: `docs/spec-entrenar-limpio-brujula.md`. Sistema PULSO v2:
spec → plan → tareas → implementar → verificar. Compuertas: /diseñador
(UI), /tester (código), /auditor (seguridad). Límite: 2 reintentos por
fallo; al tercero se cambia de enfoque o se escala a Luis.

## Tareas

| # | Tarea | Agente | Aceptación |
|---|-------|--------|------------|
| T1 | Extraer `TrainingSections.tsx` de `Train.tsx` (CoachPlan, manual, historial+publicar, importar) | /programador | Mismo comportamiento; Train ya no renderiza esas secciones |
| T2 | `ProfileTab`: grupo «Entrenamiento» con `TrainingSections` tras «Mis números» | /programador | Secciones visibles y funcionales en Perfil |
| T3 | `App.tsx`: `onGoProfile={() => goTab('perfil')}` a `Train`; `Train`→`GpsTracker` `onShowManual`; botones «Registrar manual» van a Perfil | /programador | Tocarlos abre Perfil, no expande la hoja |
| T4 | `MapView`: brújula con bearing real, tap = norte + seguir off; «Ubicación» debajo; eliminar «Girar» | /programador | Layout como maqueta; resto de controles intactos |
| T5 | `GpsTracker`: rumbo por trazo (≥10 m) → `heading`; `followHeading` grabando; umbral de cambio 10° | /programador | Mapa gira con rumbo al grabar; parado no gira |
| T6 | `npm run build` + revisión de diff | /programador | exit 0; diff solo archivos de la spec |
| T7 | Validación visual vs maqueta (disposición incluida) | /diseñador | APRUEBA o lista de desajustes concretos |
| T8 | Revisión de código y pruebas | /tester | PASS o fallos concretos |
| T9 | Auditoría de seguridad (solo lectura) | /auditor | APRUEBA o hallazgos |
| T10 | Push a `feature/entrenar-merge-p1` + Actions + APK + verificación de firma | /coordinador | APK #74, misma firma, enlace con vencimiento |

## Orden

T1–T6 en un solo encargo al /programador (cambios pequeños, un diff).
T7–T9 en paralelo sobre ese diff. Si una compuerta falla, se corrige
y se repite (máx 2 reintentos por fallo). T10 solo con las 3 en verde.

## No tocar

Música, GPS/B1, Supabase, sesiones, Capgo, firma, workflow, otros
proyectos (TV, JARVIS, escuela). Nada de sensores Bluetooth, rutas
dibujadas ni ahorro de energía (fuera de alcance, ver spec).

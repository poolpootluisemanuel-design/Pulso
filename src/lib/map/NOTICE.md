# NOTICE — Estilo de mapa PULSO (derivado de OpenFreeMap Liberty)

El estilo deportivo de PULSO (`pulsoMapStyle.ts`) se genera desde una base
Liberty vendorizada y versionada en este repo. No se descarga el JSON del
estilo en cada arranque; tiles, sprite y glifos siguen sirviéndose desde
OpenFreeMap (`tiles.openfreemap.org`).

## Origen reproducible de la base

- Archivo: `pulsoLibertyBase.json` (copia exacta de los bytes servidos).
- URL de captura: `https://tiles.openfreemap.org/styles/liberty`
- Fecha de captura: 2026-12-29 (respuesta con `last-modified`
  Mon, 28 Dec 2026 19:25:11 GMT).
- SHA-256 del archivo capturado:
  `408245464e76791801a64393c403433d09e8110eb9516040f8dc2b62584eee2a`
- Proyecto de origen: OpenFreeMap, estilos en el repo
  `hyperknot/openfreemap-styles` (estilo Liberty). La captura se hizo del
  JSON servido; no se fijó un commit del repo porque el endpoint servido
  no lo expone. Actualizar la base es una tarea explícita con diff y
  capturas, nunca automática en el teléfono.
- Sprite: `https://tiles.openfreemap.org/sprites/ofm_f384/ofm`
  (versión `ofm_f384` al capturar).
- Glifos: `https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf`
  (Noto Sans Regular/Bold/Italic verificados el 2026-12-29).
- TileJSON: `https://tiles.openfreemap.org/planet` (fuente
  `openmaptiles`, `maxzoom 14`; el mapa sobrezooma hasta 19).
- Atribución del TileJSON capturada el 2026-12-29:
  «OpenFreeMap © OpenMapTiles Data from OpenStreetMap».

## Licencias que se conservan

- Código del estilo Liberty / OpenFreeMap: BSD-3-Clause, con su aviso de
  copyright retenido en el proyecto de origen.
- Diseño del estilo Liberty: CC BY 3.0.
- OpenMapTiles (esquema y datos vectoriales): CC BY 4.0.
- Datos del mapa: © OpenStreetMap contributors (ODbL).
- Iconos del sprite: Maki / Temaki, CC0.
- Glifos: Noto Sans (SIL Open Font License).
- Relieve Natural Earth (`ne2_shaded`, solo tema claro y muy tenue):
  Natural Earth, dominio público.
- Satélite Esri World Imagery + referencia: © Esri, Maxar, Earthstar
  Geographics. La compuerta de términos de Esri antes de producción
  sigue abierta (spec §11.8); en pruebas se usa como opción manual y
  respaldo vectorial, con atribución visible.

## Decisiones explícitas

- `housenumber` existe en los tiles pero PULSO no lo pinta: descartado
  en esta versión para no saturar z17+ (spec §11.4).
- Sin terreno DEM, sin batimetría inventada, sin POI inventados: si OSM
  no trae una cancha o playa, el estilo no la fabrica.
- Identidad propia PULSO (marfil/ciruela, rosa, lila, albaricoque,
  menta). No se copia diseño, iconos ni colores de Strava ni de Mapbox.

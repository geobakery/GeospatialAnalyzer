# Changelog

All notable changes to this project will be documented in this file.

The format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Major releases include a `Breaking Changes` section at the top with migration notes.

## [Unreleased]

### Added

- Optional `decimalPlaces` (integer 0-15) in `__valueMetadata__` of a topic and on each source in `topic.json`. `valuesAtPoint` rounds the returned values to this number of decimal places; a source value overrides the topic value. The setting is listed in `valueMetadata.decimalPlaces` of the `/topics` response, and every `valuesAtPoint` feature carries it as `__decimalPlaces` (#297).
- `nearestNeighbour` has three optional parameters. On the one hand there is `minDistanceToNeighbour` (distance in meters) which excludes features closer to the input geometry than the given distance. `Count` still limits the features that have a valid distance. On the other hand there are `polygonExcludesInnerFeatures` and `polygonExcludesEntirelyInnerFeatures` which are exclusively for polygons as input geometries. `polygonExcludesInnerFeatures` excludes features that have any part inside the input polygon. `polygonExcludesEntirelyInnerFeatures` excludes features, that are entirely inside the input polygon (geometries that only intersect with the border of the Polygon are not excluded). These parameters are mutually exclusive (only one of them can be enabled at a time) and can only be used, if `minDistanceToNeighbour` is 0 or undefined (#287).
- `valuesAtPoint` now supports LineString and Polygon geometries. For a LineString, the response contains a profile of points interpolated every 10 m (`valueProfile`) and its statistics (`valueStats`). For a Polygon, it contains the statistics (`valueStats`) of all pixels covered by the Polygon, including the locations of the minimum and maximum (`minLocations`, `maxLocations`). All coordinates are `[x, y]` pairs in `outSRS`. A LineString longer than 50000 m is rejected with HTTP 400, and `minLocations`/`maxLocations` contain at most 100 locations each. The accuracy for Polygons depends on the PostGIS version: from 3.5 on, `ST_Clip` supports the parameter `touched`; older versions exclude pixels whose center is not covered by the Polygon (less accurate). The configured `decimalPlaces` also applies to `valueProfile` and `valueStats` (#268).

### Changed

- Coordinate transformation failures on `transformEsriJSONToGeoJSON` that are not caused by an unknown EPSG code now answer 500 with the message `Coordinate transformation failed` instead of 400 with `Coordinates are not valid`. `transformGeoJSONToEsriJSON` already answered 500 in this case and now uses the same message (#289).
- Values for `hoehe_r` are now rounded according to the `decimalPlaces` setting in topic.json. This also affects existing point responses for this topic.

### Fixed

- Empty geometries are now rejected by the request validation with HTTP 400 and the `message` `"Invalid user input"`. This applies to EsriJSON geometries without rings or paths or with an empty ring or path, to GeoJSON polygons without rings or with an empty ring, and to GeoJSON line strings with fewer than two positions. Previously, EsriJSON input was rejected with the generic message `Coordinates are not valid`, `transformGeoJSONToEsriJSON` answered 500 for such a polygon, and `intersect` and `within` answered 200 without results (#319).
- With `GEOSPATIAL_ANALYZER_URL_PREFIX` set, `/metrics` scrapes are no longer counted as HTTP requests, and the `endpoint` label no longer contains the prefix and API version (e.g. `/ga/v2/intersect` -> `/intersect`) (#280).
- `valuesAtPoint` now answers HTTP 400 instead of HTTP 500 for LineString and Polygon input geometries (GeoJSON and EsriJSON). The error has the same shape as other input validation errors: `message` is `"Invalid user input"` and the unsupported geometry types are listed in `detailed_errors` (#286).
- An unknown EPSG code on `transformGeoJSONToEsriJSON` now answers 400 instead of 500, and an unknown WKID on `transformEsriJSONToGeoJSON` returns the specific message `EPSG code "EPSG:<code>" not found` instead of the generic `Coordinates are not valid` (#289).

## [2.1.0] - 2026-10-12

### Highlights

`intersect` and `within` now support an optional `buffer` parameter to expand input geometries by a distance in meters before evaluating the spatial predicate (#247). With `returnBufferGeometry: true`, the buffer geometries are returned as additional features.

### Added

- `GEOSPATIAL_ANALYZER_CORS_ORIGINS` environment variable to configure allowed CORS origins as a comma-separated list. CORS remains disabled when the variable is unset (#254).
- `sn_flurstueck_f`/`flurstueck_f` now provide `gemarkungsschluessel` and `gemarkungsname` (#255).
- `intersect` and `within` accept an optional `buffer` parameter specifying a distance in meters (0 - 20000). The buffer expands each input geometry before evaluating the spatial predicate. Arcs are approximated by line segments with a maximum deviation of 10 cm from the exact arc. When `returnBufferGeometry` is `true`, the response additionally includes a separate feature for the buffer geometry of each input, marked with the `__buffer` and `__bufferDistance` properties. It requires `buffer` to be greater than 0, otherwise the request is rejected with HTTP 400 (#247).

### Changed

- The runtime image no longer includes npm, Corepack or Yarn. The app runs directly with `node dist/main.js`. This also removes the image scan finding for CVE-2026-59873 in the bundled `node-tar` 7.5.13, which was not reachable at runtime (#224).

### Deprecated

- `gemarkung` of `sn_flurstueck_f`/`flurstueck_f` is deprecated and will be removed in API v3. Use `gemarkungsschluessel` instead. It contains the same value (#255).

### Fixed

- `GEOSPATIAL_ANALYZER_STATEMENT_TIMEOUT_MS` and `GEOSPATIAL_ANALYZER_QUERY_TIMEOUT_MS` are now applied. Both were ignored due to incorrect environment variable names (#228).
- Database errors unrelated to timeouts are no longer returned as HTTP 422 instead of 500 (#220).

**Contributors:** @NtnHgr, @sebeweiss, @dependabot[bot]

**Full Changelog:** https://github.com/geobakery/GeospatialAnalyzer/compare/v2.0.0...v2.1.0

## [2.0.0] - 2026-05-29

### Highlights

The API base path moves to `/v2/`. Height values from raster topics are now returned in meters (previously centimeters). The `/topics` response includes attributes, and optional value metadata and provider attribution. A new Prometheus `/metrics` endpoint is available.

### Breaking Changes

- API base path: `/v1/*` → `/v2/*`.
- Height values from raster topics are returned in meters instead of centimeters. The response field is renamed `__height` → `height` (#79).
- Topic attribute names changed and the bundled database dump matches the new names (#163, #178). Re-fetch `/v2/topics` to look up the new attribute names.
- Topic identifiers in the bundled `topic.json` were renamed (e.g. `sn_land` → `sn_land_f`, `sn_natura2000_gebiet` → `sn_natura2000_f`). Re-fetch `/v2/topics` for the current list.
- `/health` no longer has a version prefix; call `/health` directly.
- Environment variables renamed to `UPPER_SNAKE_CASE` (#70).

#### Migration from v1

1. Replace `/v1/` with `/v2/` in API URLs.
2. Update clients that read height values: now meters (was centimeters), and the property is `height` (was `__height`).
3. Re-fetch `/v2/topics` for the renamed topic identifiers and attribute names.
4. Rename environment variables in deployment configs to `UPPER_SNAKE_CASE`.
5. Health probes: use `/health` (no version prefix).

### Added

- `/metrics` endpoint for Prometheus. Metrics are prefixed with `geospatialanalyzer` and initialized to zero (#75).
- Env flag to hide the `/metrics` endpoint in the OpenAPI document (#120). Useful for production environments where the endpoint is only available to specific services inside a privileged network.
- `GEOSPATIAL_ANALYZER_URL_PREFIX` env variable to configure a global URL prefix (#94).
- Topic group filter: one configuration file serves both demo and production topics. Can be filtered by setting `GEOSPATIAL_ANALYZER_TOPIC_GROUP_FILTER` e.g. to `demodata`. (#85)
- Static OpenAPI spec files (`openapi.yaml`, `openapi.json`) served at `/v2/openapi.{yaml,json}`, regenerated on app startup (#124).
- `__unit` and `__verticalDatum` properties on `valuesAtPoint` feature responses (#108).
- `attributes` field on the `/topics` response (#132).
- Optional `valueMetadata` and provider `attribution` blocks on the `/topics` response (#108, #132, #161, #163, #178).
- DB-init Dockerfile that hard-resets and loads a default data dump (#107).

### Changed

- Topic and topic-all configuration files merged into one; group filter replaces the dual-file setup.
- Removed duplicate metadata properties from internal topic types.
- Internal rename: `DB_NAME_NAME` → `SOURCE_NAME_PROPERTY`.
- Bundled `topic.json` and demo data dump use the database schema `ga` (previously `spatialyzer_demo`); source table paths in `__source__` updated accordingly. Self-hosted deployments need to either migrate their schema or adapt their `topic.json`.
- Internal tooling: ESLint migrated to flat config (#145), Jest 30, `@types/node` 25, Node.js base images bumped within the v24 line, plus routine Dependabot updates across runtime deps, GitHub Actions, and `@swc/core`.

### Fixed

- Swagger UI uses the global URL prefix for local API doc routing (#172). Previous solution did not work with the node dev server.
- `esrijson` output format returns the correct geometry (#81).
- `valuesAtPoint` with `"returnGeometry": true` no longer fails.
- Example geometries and DTO example coordinates corrected to match the demo data (#119).

### Security

- Updated all dependencies. Includes fixes for known CVEs.
- Dependency settings hardened against supply-chain attacks (#150).
- `pnpm` pinned to 11.1.2 with dependency build scripts disabled by default (#165).
- SBOM is now attested and uploaded to the github attestation page (see https://github.com/geobakery/GeospatialAnalyzer/attestations).

**Contributors:** @dschlarmann, @einspanier, @sebeweiss, @TimMoser92, @dependabot[bot]

**Full Changelog:** https://github.com/geobakery/GeospatialAnalyzer/compare/v1.3.0...v2.0.0

## [1.3.0] - 2025-10-30

### Added

- Graceful shutdown handler.
- `engines` property in `package.json` to warn on unsupported Node.js versions.

### Changed

- Docker / Podman: hardened Dockerfile and upgraded Node.js to Active LTS v24.

### Fixed

- Transform-service handling improvements for CRS definitions.

### Security

- Dependencies updated to their latest major versions, addressing security vulnerabilities.

**Full Changelog:** https://github.com/geobakery/GeospatialAnalyzer/compare/v1.2.1...v1.3.0

## [1.2.1] - 2025-06-23

### Fixed

- `proj4.defs()` API compatibility after a dependency update.

### Security

- Dependencies updated to address several security vulnerabilities.

**Full Changelog:** https://github.com/geobakery/GeospatialAnalyzer/compare/v1.2.0...v1.2.1

## [1.2.0] - 2025-01-16

### Added

- Non-root user configuration for the production Docker deployment.

### Changed

- Docker (production): `pnpm-lock.yaml` included in the build; `--frozen-lockfile` enforced for reproducible builds.

### Security

- Dependencies updated to address several security vulnerabilities.

**Full Changelog:** https://github.com/geobakery/GeospatialAnalyzer/compare/v1.1.0...v1.2.0

## [1.1.0] - 2024-11-12

### Added

- Nginx integration for Docker deployments, including `nginx.config` and a startup script.

### Changed

- API structure updated for stricter OpenAPI 3.0 compliance after a `@nestjs/swagger` upgrade.
- Docker (production): `Dockerfile-prod` cleaned and optimized; `docker-compose-prod.yml` improved; database port no longer forwarded by default; ports configurable via environment variables; logging configured for the application and Nginx.

### Security

- Dependencies updated to address several security vulnerabilities.

**Full Changelog:** https://github.com/geobakery/GeospatialAnalyzer/compare/v1.0.0...v1.1.0

## [1.0.0] - 2024-07-12

Initial stable release. Compared to [1.0.0-rc1], this release fixes typos and polished the documentation (#45).

**Full Changelog:** https://github.com/geobakery/GeospatialAnalyzer/compare/v1.0.0-rc1...v1.0.0

## [1.0.0-rc1] - 2024-05-30

Initial release candidate. README and documentation finalized for the first public release (#44).

[Unreleased]: https://github.com/geobakery/GeospatialAnalyzer/compare/v2.1.0...HEAD
[2.1.0]: https://github.com/geobakery/GeospatialAnalyzer/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/geobakery/GeospatialAnalyzer/compare/v1.3.0...v2.0.0
[1.3.0]: https://github.com/geobakery/GeospatialAnalyzer/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/geobakery/GeospatialAnalyzer/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/geobakery/GeospatialAnalyzer/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/geobakery/GeospatialAnalyzer/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/geobakery/GeospatialAnalyzer/compare/v1.0.0-rc1...v1.0.0
[1.0.0-rc1]: https://github.com/geobakery/GeospatialAnalyzer/releases/tag/v1.0.0-rc1

import { Injectable } from '@nestjs/common';
import { DataSource, SelectQueryBuilder } from 'typeorm';
import { DbAdapterService, SqlParameter } from '../db-adapter.service';
import {
  DB_GEOMETRY_NAME,
  MAX_DECIMAL_PLACES,
  MAX_EXTREMUM_LOCATIONS,
} from '../general.constants';

@Injectable()
export class PostgresService extends DbAdapterService {
  private roundValue(expression: string, decimalPlaces: number): string {
    // The value ends up in the SQL text, so only a bounded non-negative integer is allowed.
    if (
      !Number.isInteger(decimalPlaces) ||
      decimalPlaces < 0 ||
      decimalPlaces > MAX_DECIMAL_PLACES
    ) {
      throw new Error(
        `decimalPlaces must be an integer between 0 and ${MAX_DECIMAL_PLACES}, got ${decimalPlaces}`,
      );
    }
    return `ROUND((${expression})::numeric, ${decimalPlaces})::double precision`;
  }

  private clipTouchedArg = '';

  private configured?: Promise<void>;

  override configure(dataSource: DataSource): Promise<void> {
    this.configured ??= this.detectClipTouchedSupport(dataSource).catch(
      (error) => {
        this.configured = undefined; // do not cache a failure
        throw error;
      },
    );
    return this.configured;
  }

  private async detectClipTouchedSupport(
    dataSource: DataSource,
  ): Promise<void> {
    const [row] = await dataSource.query(
      'SELECT PostGIS_Lib_Version() AS version',
    );
    const version: string | undefined = row?.version;
    if (!version) {
      throw new Error('Could not determine PostGIS version');
    }
    const match = version.match(/^(\d+)\.(\d+)/);
    if (!match) {
      throw new Error(`Invalid PostGIS version: ${version}`);
    }
    const major = Number(match[1]);
    const minor = Number(match[2]);
    // The `touched` parameter of ST_Clip exists since PostGIS 3.5.
    this.clipTouchedArg =
      major > 3 || (major === 3 && minor >= 5) ? ', true' : '';
  }

  private roundIfConfigured(
    expression: string,
    decimalPlaces?: number,
  ): string {
    return decimalPlaces === undefined
      ? expression
      : this.roundValue(expression, decimalPlaces);
  }

  private assertSrid(srid: number): number {
    // ends up in the SQL text
    if (!Number.isInteger(srid) || srid <= 0) {
      throw new Error(`Invalid SRID: ${srid}`);
    }
    return srid;
  }

  override areFeaturesIntersecting(
    feature: SqlParameter,
    other: SqlParameter,
  ): string {
    return `ST_intersects(${feature.value}, ${other.value})`;
  }

  override isFeatureWithin(inner: SqlParameter, outer: SqlParameter): string {
    return `ST_within(${inner.value}, ${outer.value})`;
  }

  override getFeatureDistance(
    feature: SqlParameter,
    other: SqlParameter,
  ): string {
    return `ST_distance(${feature.value}, ${other.value})`;
  }

  override getValueAtFeature(
    point: SqlParameter,
    raster: SqlParameter,
    decimalPlaces?: number,
  ): string {
    const value = `ST_value(${raster.value}, ${point.value})`;
    return this.roundIfConfigured(value, decimalPlaces);
  }

  /**
   * The line is interpolated into evenly spaced sample points
   * (`interpolationDistance` meters apart, measured geodetically, always
   * including start and end). For each point the value is read from the tile
   * that contains it, found via the spatial index of the source table.
   *
   * Points without raster coverage yield `value: null`.
   * `location` is returned in `outSrid`.
   */

  override getLineValueProfile(
    feature: SqlParameter,
    interpolationDistance: SqlParameter,
    sourceTable: string,
    srid: number,
    outSrid: number,
    decimalPlaces?: number,
  ): string {
    const r = (expression: string) =>
      this.roundIfConfigured(expression, decimalPlaces); // [C1]
    const out = this.assertSrid(outSrid); // [C3]
    const lineGeometry = `ST_LineMerge(${feature.value}::geometry)`;

    return `(
      WITH line AS MATERIALIZED (
        SELECT ${lineGeometry} AS geom
      ),
      line_parts AS MATERIALIZED (
        SELECT
          d.path AS part_path,
          d.geom AS geom
        FROM line
        CROSS JOIN LATERAL ST_Dump(line.geom) AS d
      ),
      vertices AS MATERIALIZED (
        SELECT
          lp.part_path,
          (p).path[1] AS vertex_idx,
          (p).geom AS pt
        FROM line_parts lp
        CROSS JOIN LATERAL ST_DumpPoints(lp.geom) AS p
      ),
      segment_vertices AS MATERIALIZED (
        SELECT
          part_path,
          vertex_idx,
          pt AS start_pt,
          LEAD(pt) OVER (
            PARTITION BY part_path
            ORDER BY vertex_idx
          ) AS end_pt
        FROM vertices
      ),
      segments_base AS MATERIALIZED (
        SELECT
          part_path,
          vertex_idx,
          ST_MakeLine(start_pt, end_pt) AS geom,
          ST_Length(
            ST_MakeLine(start_pt, end_pt)::geography
          ) AS length
        FROM segment_vertices
        WHERE end_pt IS NOT NULL
      ),
      segments AS MATERIALIZED (
        SELECT
          part_path,
          ROW_NUMBER() OVER (
            PARTITION BY part_path
            ORDER BY vertex_idx
          ) AS segment_idx,
          vertex_idx,
          geom,
          length,
          COALESCE(
            SUM(length) OVER (
              PARTITION BY part_path
              ORDER BY vertex_idx
              ROWS BETWEEN UNBOUNDED PRECEDING
                AND 1 PRECEDING
            ),
            0
          ) AS distance_before
        FROM segments_base
        WHERE length > 0
      ),
      segment_samples AS MATERIALIZED (
        SELECT
          s.part_path,
          s.vertex_idx,
          points.i AS sample_idx,
          (
            points.i = 0
            OR points.i = points.point_count
          ) AS is_vertex,
          s.distance_before
            + CASE
                WHEN points.i = points.point_count
                  THEN s.length
                ELSE points.i::double precision
                  * ${interpolationDistance.value}
              END AS distance_from_start,
          ST_Transform(
            ST_LineInterpolatePoint(
              s.geom,
              CASE
                WHEN points.i = points.point_count
                  THEN 1.0
                ELSE
                  (
                    points.i::double precision
                    * ${interpolationDistance.value}
                  ) / s.length
              END
            ),
            ${srid}
          ) AS pt
        FROM segments s
        CROSS JOIN LATERAL (
          SELECT
            i,
            CEIL(
              s.length / ${interpolationDistance.value}
            )::int AS point_count
          FROM generate_series(
            0,
            CEIL(
              s.length / ${interpolationDistance.value}
            )::int
          ) AS i
        ) points
        WHERE
          s.length > 0
          AND (
            points.i > 0
            OR s.segment_idx = 1
          )
      ),
      sample_points AS MATERIALIZED (
        SELECT
          ROW_NUMBER() OVER (
            ORDER BY part_path, vertex_idx, sample_idx
          ) - 1 AS idx,
          is_vertex,
          distance_from_start,
          pt
        FROM segment_samples
      ),
      point_values AS MATERIALIZED (
        SELECT
          sp.idx,
          sp.is_vertex,
          sp.distance_from_start,
          ${r('raster_value.value')} AS value,
          ST_X(o.geom) AS x,
          ST_Y(o.geom) AS y
        FROM sample_points sp
        LEFT JOIN LATERAL (
          SELECT
            MAX(ST_Value(rast, sp.pt)) AS value
          FROM ${sourceTable}
          WHERE ST_Intersects(rast, sp.pt)
        ) raster_value ON TRUE
        CROSS JOIN LATERAL (
          SELECT ST_Transform(sp.pt, ${out}) AS geom
        ) o
      )
      SELECT json_build_object(
        'valueStats', json_build_object(
          'min', ${r('MIN(value)')},
          'max', ${r('MAX(value)')},
          'sum', ${r('SUM(value)')},
          'mean', ${r('AVG(value)')},
          'stddev', ${r('STDDEV_POP(value)')},
          'count', COUNT(*),
          'countWithValue', COUNT(value),
          'countNoValue', COUNT(*) - COUNT(value)
        ),
        'valueProfile', json_agg(
          json_build_object(
            'index', idx,
            'value', value,
            'isVertex', is_vertex,
            'chainageMeters', ROUND(distance_from_start::numeric, 2),
            'location', json_build_array(x, y)
          )
          ORDER BY idx
        )
      )
      FROM point_values
    )`;
  }

  override getGeometryValidation(feature: SqlParameter): string {
    return `
      SELECT
        ST_IsValid(geom) AS is_valid,
        ST_IsValidReason(geom) AS reason
      FROM (
        SELECT ST_GeomFromEWKT(${feature.value}) AS geom
      ) input
    `;
  }

  override getGeodeticLength(feature: SqlParameter): string {
    return `SELECT ST_Length(ST_GeomFromEWKT(${feature.value})::geography) AS length_meters`;
  }

  override getPolygonValueStats(
    feature: SqlParameter,
    sourceTable: string,
    sourceAlias: string,
    srid: number,
    outSrid: number,
    decimalPlaces?: number,
  ): string {
    const r = (expression: string) =>
      this.roundIfConfigured(expression, decimalPlaces); // [C1]
    const out = this.assertSrid(outSrid); // [C3]
    const polygon = `ST_Transform(${feature.value}::text, ${srid})`;

    return `(
      WITH polygon AS MATERIALIZED (
        SELECT ${polygon} AS geom
      ),

      clipped_rast AS MATERIALIZED (
        SELECT
          CASE
            WHEN w.inside THEN "${sourceAlias}".rast
            ELSE ST_Clip(
              "${sourceAlias}".rast,
              polygon.geom,
              true${this.clipTouchedArg}
            )
          END AS rast,

          CASE
            WHEN w.inside THEN
              ST_Width("${sourceAlias}".rast)::bigint
                * ST_Height("${sourceAlias}".rast)
            ELSE ST_Count(
              ST_Clip(
                ST_AddBand(
                  ST_MakeEmptyRaster("${sourceAlias}".rast),
                  '8BUI'::text, 1, 0
                ),
                polygon.geom,
                true${this.clipTouchedArg}
              ),
              1,
              true
            )::bigint
          END AS pixel_count

        FROM ${sourceTable} "${sourceAlias}"
        CROSS JOIN polygon
        CROSS JOIN LATERAL (
          SELECT ST_Within(
            ST_ConvexHull("${sourceAlias}".rast),
            polygon.geom
          ) AS inside
        ) w
        WHERE ST_Intersects("${sourceAlias}".rast, polygon.geom)
      ),

      stats AS MATERIALIZED (
        SELECT
          ST_SummaryStatsAgg(rast, 1, true) AS stats,
          SUM(pixel_count) AS total_count
        FROM clipped_rast
      ),

      tile_ext AS (
        SELECT
          rast,
          (s).min AS tmin,
          (s).max AS tmax
        FROM (
          SELECT rast, ST_SummaryStats(rast, 1, true) AS s
          FROM clipped_rast
        ) t
        WHERE (s).count > 0
      ),

      candidates AS MATERIALIZED (
        SELECT
          t.rast,
          (t.tmin = (st.stats).min) AS has_min,
          (t.tmax = (st.stats).max) AS has_max
        FROM tile_ext t
        CROSS JOIN stats st
        WHERE t.tmin = (st.stats).min
          OR t.tmax = (st.stats).max
      ),

      extreme_pixels AS (
        SELECT
          c.has_min,
          c.has_max,
          p.val AS value,
          ST_Transform(p.geom, ${out}) AS geom
        FROM candidates c
        CROSS JOIN LATERAL ST_PixelAsCentroids(c.rast, 1, true) p
      ),

      min_locations AS (
        SELECT ep.geom
        FROM extreme_pixels ep
        CROSS JOIN stats st
        WHERE ep.has_min AND ep.value = (st.stats).min
      ),

      max_locations AS (
        SELECT ep.geom
        FROM extreme_pixels ep
        CROSS JOIN stats st
        WHERE ep.has_max AND ep.value = (st.stats).max
      ),

      counts AS (
        SELECT
          stats,
          COALESCE(total_count, 0) AS total_count,
          COALESCE((stats).count, 0) AS count_with_value
        FROM stats
      )

      SELECT json_build_object(
        'min', ${r('(stats).min')},
        'max', ${r('(stats).max')},
        'sum', ${r('(stats).sum')},
        'mean', ${r('(stats).mean')},
        'stddev', ${r('(stats).stddev')},

        'count', total_count,
        'countWithValue', count_with_value,
        'countNoValue', total_count - count_with_value,

        'minLocations', (
          SELECT COALESCE(
            json_agg(
              json_build_array(ST_X(geom), ST_Y(geom))
              ORDER BY ST_X(geom), ST_Y(geom)
            ),
            '[]'::json
          )
          FROM (
            SELECT geom FROM min_locations
            ORDER BY ST_X(geom), ST_Y(geom)
            LIMIT ${MAX_EXTREMUM_LOCATIONS}
          ) limited
        ),

        'maxLocations', (
          SELECT COALESCE(
            json_agg(
              json_build_array(ST_X(geom), ST_Y(geom))
              ORDER BY ST_X(geom), ST_Y(geom)
            ),
            '[]'::json
          )
          FROM (
            SELECT geom FROM max_locations
            ORDER BY ST_X(geom), ST_Y(geom)
            LIMIT ${MAX_EXTREMUM_LOCATIONS}
          ) limited
        )
      )
      FROM counts
    )`;
  }

  override transformFeature(featureWkt: SqlParameter, toCrs: number): string {
    return `ST_TRANSFORM(${featureWkt.value}::text, ${toCrs})`;
  }

  override bufferFeature(
    feature: SqlParameter,
    distance: SqlParameter,
    srid: number,
    quadSegs: number,
  ): string {
    return `ST_Transform(
              ST_Buffer(
                ST_Transform(${feature.value}, 4326)::geography,
              ${distance.value}, 'quad_segs=${quadSegs}')::geometry,
            ${srid})`;
  }

  override getJsonStructure(returnGeometry: boolean): string {
    const recordValue = returnGeometry
      ? `ST_AsGeoJSON(
          CASE 
            WHEN ST_IsEmpty(${this.getJsonRecordAlias()}.${DB_GEOMETRY_NAME}) 
            THEN ${this.getJsonRecordAlias()}.${DB_GEOMETRY_NAME}
            ELSE ST_Transform(${this.getJsonRecordAlias()}.${DB_GEOMETRY_NAME}, 4326)
          END
        )::jsonb`
      : "'null'";

    return `json_build_object(
      'type', 'FeatureCollection',
      'features', jsonb_agg(
        jsonb_set(
          ST_AsGeoJSON(${this.getJsonRecordAlias()}.*)::jsonb,
          '{geometry}',
          ${recordValue}
        )
      ))
    `;
  }

  override getBufferJsonStructure(
    bufferGeometry: string,
    bufferDistance: string,
  ): string {
    return `
      json_build_object(
        'type', 'FeatureCollection',
        'features', json_build_array(
          json_build_object(
            'type', 'Feature',
            'geometry',
            ST_AsGeoJSON(${bufferGeometry})::json,
            'properties',
            json_build_object(
              '__buffer', true,
              '__bufferDistance', ${bufferDistance}
            )
          )
        )
      )
    `;
  }

  override getJsonRecordAlias(): string {
    return 'custom_from_select';
  }

  override injectGeometryField(qb: SelectQueryBuilder<unknown>): void {
    qb.setParameter('dummyWkt', 'POINT EMPTY').addSelect(
      ':dummyWkt::geometry',
      DB_GEOMETRY_NAME,
    );
  }

  override unionAll(queries: string[]): string {
    return '((' + queries.join(') UNION ALL (') + '))';
  }

  override hasNoPartInside(polygon: SqlParameter, other: SqlParameter): string {
    return `(NOT ST_Intersects(${polygon.value}, ${other.value}) OR ST_Touches(${polygon.value}, ${other.value}))`;
  }

  override isNotEntirelyInside(
    polygon: SqlParameter,
    other: SqlParameter,
  ): string {
    return `NOT ST_Contains(${polygon.value}, ${other.value})`;
  }
}

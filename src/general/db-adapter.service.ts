import { Injectable } from '@nestjs/common';
import { DataSource, SelectQueryBuilder } from 'typeorm';

export interface SqlParameter {
  raw: true; //Important: if raw should be changed to a real boolean value, there could be a risk of a sql injection
  value: string;
}

@Injectable()
/**
 * @TODO TypeORM provides a somewhat hidden `Raw()`-helper function to build
 *       expressions (maybe only in WHERE clauses?) while still allowing easy
 *       parametrization. This might greatly simplify/tidy up some of the
 *       methods here.
 * @see https://typeorm.io/find-options#advanced-options Callback-style "Raw" examples
 */
export abstract class DbAdapterService {
  abstract areFeaturesIntersecting(
    feature: SqlParameter,
    other: SqlParameter,
  ): string;

  abstract isFeatureWithin(inner: SqlParameter, outer: SqlParameter): string;

  abstract getFeatureDistance(
    feature: SqlParameter,
    other: SqlParameter,
  ): string;

  abstract getValueAtFeature(
    point: SqlParameter,
    raster: SqlParameter,
    decimalPlaces?: number,
  ): string;

  abstract bufferFeature(
    feature: SqlParameter,
    distance: SqlParameter,
    srid: number,
    quadSegs: number,
  ): string;

  abstract getBufferJsonStructure(
    bufferGeometry: string,
    bufferDistance: string,
  ): string;

  abstract getLineValueProfile(
    feature: SqlParameter,
    interpolationDistance: SqlParameter,
    sourceTable: string,
    srid: number,
    outSrid: number,
    decimalPlaces?: number,
  ): string;

  abstract getGeometryValidation(feature: SqlParameter): string;

  abstract getGeodeticLength(feature: SqlParameter): string;

  abstract getPolygonValueStats(
    feature: SqlParameter,
    sourceTable: string,
    sourceAlias: string,
    srid: number,
    outSrid: number,
    decimalPlaces?: number,
  ): string;

  abstract transformFeature(featureWkt: SqlParameter, toCrs: number): string;

  abstract getJsonStructure(returnGeometry: boolean): string;

  abstract getJsonRecordAlias(): string;

  /**
   * Adds a `geometry` type column with some default geometry to the query builder's current SELECT clause.
   *
   * Some DBMS require a `geometry` column in order to construct the GeoJSON result structure. Not all geospatial
   * queries have access to such a column, so this method can be used to inject one with a "dummy" value instead.
   *
   * @see {@link DbAdapterService.getJsonStructure} This expression might require a `geometry` type column.
   */
  abstract injectGeometryField(qb: SelectQueryBuilder<unknown>): void;

  abstract unionAll(queries: string[]): string;

  /** True if the other geometry does not intersect the polygon's interior. */
  abstract hasNoPartInside(polygon: SqlParameter, other: SqlParameter): string;

  /** True if the other geometry is not entirely contained within the polygon. */
  abstract isNotEntirelyInside(
    polygon: SqlParameter,
    other: SqlParameter,
  ): string;

  configure(_dataSource: DataSource): Promise<void> {
    return Promise.resolve();
  }
}

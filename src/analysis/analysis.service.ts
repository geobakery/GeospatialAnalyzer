import {
  BadRequestException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, QueryFailedError } from 'typeorm';
import {
  DB_DIST_NAME,
  DB_GEOMETRY_NAME,
  DB_HEIGHT_NAME,
  DB_GRID_DATA_NAME,
  HTTP_STATUS_SQL_TIMEOUT,
  SOURCE_NAME_PROPERTY,
} from '../general/general.constants';
import { GeneralService } from '../general/general.service';
import { Source, SupportedTopics } from '../general/general.interface';
import {
  GeometryValidatedEndpoint,
  validateGeometryTypes,
} from '../general/geometry-type-validation';
import {
  ExecuteRequest,
  InlineFeature,
  Operand,
  OUT_CRS,
} from './execute-request';

const DEFAULT_ANALYSIS_SRID = 25833;
const MAX_SUBJECT_FEATURES = 1000;

type ResolvedOperand =
  | { kind: 'inline'; features: InlineFeature[] }
  | { kind: 'collection'; id: string };

type Row = {
  subject_id: string;
  subject_props: Record<string, unknown>;
  found: boolean | null;
  props: Record<string, unknown> | null;
  geometry: object | null;
  ref_id?: string | null;
};

/** Sammelt Werte und liefert die passenden Platzhalter $1, $2, ... */
class Params {
  readonly values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

@Injectable()
export class AnalysisService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly generalService: GeneralService,
  ) {}

  async execute(processId: string, request: ExecuteRequest) {
    if (!(processId in this.generalService.methodeTopicSupport)) {
      throw new NotFoundException(`Unknown process '${processId}'`);
    }
    const process = processId as GeometryValidatedEndpoint &
      keyof SupportedTopics;

    const subject = this.resolve(request.inputs.subject);
    const reference = this.resolve(request.inputs.reference);
    this.assertValid(process, subject, reference, request);

    try {
      const subjectCount = await this.checkSubject(process, subject);
      const features =
        process === 'valuesAtPoint'
          ? await this.values(subject, reference, request)
          : await this.vector(process, subject, reference, request);

      const crs = request.inputs.outCoordRefSys;
      return {
        type: 'FeatureCollection',
        ...(crs && OUT_CRS[crs] !== 4326 ? { coordRefSys: crs } : {}),
        ...(process === 'valuesAtPoint'
          ? { numberOfSubjects: subjectCount, numberReturned: features.length }
          : {}),
        features,
      };
    } catch (e) {
      if (
        e instanceof QueryFailedError &&
        this.generalService.isTimeoutError(e)
      ) {
        throw new HttpException(
          'The request cannot be processed in a timely manner',
          HTTP_STATUS_SQL_TIMEOUT,
        );
      }
      throw e;
    }
  }

  // ---------- Operanden ----------

  /** href wird nur auf ein lokales Topic abgebildet, es gibt keinen HTTP-Abruf. */
  private resolve(operand: Operand): ResolvedOperand {
    if ('value' in operand) {
      return { kind: 'inline', features: operand.value.features };
    }
    const id = /\/collections\/(\w+)\/items\/?$/.exec(operand.href)?.[1];
    if (!id || !this.generalService.checkTopics([id])) {
      throw new BadRequestException(`Unknown collection: ${operand.href}`);
    }
    return { kind: 'collection', id };
  }

  private vectorSource(id: string): Source {
    const source = this.generalService.getSourceForIdentifier(id);
    if (!source) {
      throw new BadRequestException(`'${id}' is not a vector collection`);
    }
    return source;
  }

  private assertValid(
    process: GeometryValidatedEndpoint & keyof SupportedTopics,
    subject: ResolvedOperand,
    reference: ResolvedOperand,
    { inputs }: ExecuteRequest,
  ): void {
    this.generalService.assertDataTypes(
      process,
      subject.kind === 'collection' ? subject.id : null,
      reference.kind === 'collection' ? reference.id : null,
    );
    if (
      reference.kind === 'collection' &&
      !this.generalService.methodeTopicSupport[process].some((t) =>
        t.identifiers.includes(reference.id),
      )
    ) {
      throw new BadRequestException(
        `Collection '${reference.id}' does not support ${process}`,
      );
    }

    for (const operand of [subject, reference]) {
      if (operand.kind !== 'inline') continue;
      validateGeometryTypes(process, operand.features);
      for (const { geometry } of operand.features) {
        if (geometry?.type !== 'Polygon') continue;
        const closed = geometry.coordinates.every(
          (ring) =>
            ring.length >= 4 &&
            ring[0][0] === ring[ring.length - 1][0] &&
            ring[0][1] === ring[ring.length - 1][1],
        );
        if (!closed) {
          throw new BadRequestException(
            'Polygon rings need at least 4 positions and must be closed',
          );
        }
      }
    }

    const innerExclusion = inputs.polygonExcludesInnerFeatures;
    const entireExclusion = inputs.polygonExcludesEntirelyInnerFeatures;
    const exclusion = innerExclusion || entireExclusion;

    if (process !== 'nearestNeighbour') {
      const used = [
        inputs.count,
        inputs.maxDistanceToNeighbour,
        inputs.minDistanceToNeighbour,
        innerExclusion,
        entireExclusion,
      ].some((v) => v !== undefined);
      if (used) {
        throw new BadRequestException(
          `Neighbour parameters are not allowed for ${process}`,
        );
      }
      return;
    }

    const min = inputs.minDistanceToNeighbour ?? 0;
    const max = inputs.maxDistanceToNeighbour;
    if (inputs.count === undefined || max === undefined) {
      throw new BadRequestException(
        'count and maxDistanceToNeighbour are required',
      );
    }
    if (max && min >= max) {
      throw new BadRequestException(
        'minDistanceToNeighbour must be less than maxDistanceToNeighbour',
      );
    }
    if (innerExclusion && entireExclusion) {
      throw new BadRequestException(
        'Only one polygon exclusion option can be used',
      );
    }
    if (exclusion && min > 0) {
      throw new BadRequestException(
        'Polygon exclusion cannot be used with minDistanceToNeighbour > 0',
      );
    }
    if (
      exclusion &&
      (subject.kind !== 'inline' ||
        subject.features.some((f) => f.geometry?.type !== 'Polygon'))
    ) {
      throw new BadRequestException(
        'Polygon exclusion requires inline Polygon subjects',
      );
    }
  }

  /** Zählt die Subjects und begrenzt große Collections. */
  private async checkSubject(
    process: string,
    subject: ResolvedOperand,
  ): Promise<number> {
    if (subject.kind === 'inline') return subject.features.length;

    const { source } = this.vectorSource(subject.id);
    const [result] = await this.dataSource.query(
      `SELECT count(*)::int AS n,
              bool_and(ST_GeometryType(g) = 'ST_Point') AS points
         FROM (SELECT ${DB_GEOMETRY_NAME} AS g FROM ${source}
                LIMIT ${MAX_SUBJECT_FEATURES + 1}) x`,
    );
    if (result.n > MAX_SUBJECT_FEATURES) {
      throw new BadRequestException(
        `A subject collection may contain at most ${MAX_SUBJECT_FEATURES} features`,
      );
    }
    if (process === 'valuesAtPoint' && !result.points) {
      throw new BadRequestException('valuesAtPoint requires point subjects');
    }
    return result.n;
  }

  // ---------- SQL ----------

  private propsSql(id: string): string {
    const fields =
      this.generalService.identifierAllowedAttributesMap.get(id) ?? [];
    if (fields.includes('*')) return `to_jsonb(t) - '${DB_GEOMETRY_NAME}'`;
    // Feldnamen stammen aus der topic.json, nicht aus dem Request
    return `jsonb_build_object(${fields.map((f) => `'${f}', t.${f}`).join(', ')})`;
  }

  /** Jeder Operand wird zu einer Relation mit (ord, fid, geom, props). */
  private relation(
    operand: ResolvedOperand,
    srid: number,
    params: Params,
    withOrder: boolean,
  ): string {
    if (operand.kind === 'inline') {
      return `
        SELECT f.ord,
               COALESCE(f.value->>'id', '__ID_' || (f.ord - 1)) AS fid,
               ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(f.value->'geometry'), 4326), ${srid}) AS geom,
               COALESCE(f.value->'properties', '{}'::jsonb) AS props
          FROM jsonb_array_elements(${params.add(JSON.stringify(operand.features))}::jsonb)
               WITH ORDINALITY AS f(value, ord)`;
    }

    const source = this.vectorSource(operand.id);
    // Die Reference bleibt untransformiert, damit der räumliche Index greift
    const geom =
      source.srid === srid
        ? `t.${DB_GEOMETRY_NAME}`
        : `ST_Transform(t.${DB_GEOMETRY_NAME}, ${srid})`;
    // row_number nur für Subjects, es würde sonst die Indexnutzung verhindern
    const order = withOrder
      ? `row_number() OVER () AS ord, (row_number() OVER ())::text AS fid,`
      : '';
    return `SELECT ${order} ${geom} AS geom, ${this.propsSql(operand.id)} AS props
              FROM ${source.source} t`;
  }

  private async vector(
    process: GeometryValidatedEndpoint,
    subject: ResolvedOperand,
    reference: ResolvedOperand,
    { inputs }: ExecuteRequest,
  ) {
    const adapter = this.generalService.getDbAdapter();
    const srid =
      reference.kind === 'collection'
        ? this.vectorSource(reference.id).srid
        : subject.kind === 'collection'
          ? this.vectorSource(subject.id).srid
          : DEFAULT_ANALYSIS_SRID;

    const params = new Params();
    const subjectSql = this.relation(subject, srid, params, true);
    const referenceSql = this.relation(reference, srid, params, false);

    const s = { raw: true as const, value: 's.geom' };
    const r = { raw: true as const, value: 'r.geom' };
    const distance = adapter.getFeatureDistance(s, r);
    const where: string[] = [];
    let extra = '';
    let tail = '';

    if (process === 'intersect') {
      where.push(adapter.areFeaturesIntersecting(s, r));
    } else if (process === 'within') {
      where.push(adapter.isFeatureWithin(s, r));
    } else {
      const max = inputs.maxDistanceToNeighbour;
      const min = inputs.minDistanceToNeighbour ?? 0;
      if (max) {
        where.push(`ST_DWithin(r.geom, s.geom, ${params.add(max)})`);
      }
      if (min > 0) where.push(`${distance} >= ${params.add(min)}`);
      if (inputs.polygonExcludesInnerFeatures) {
        where.push(adapter.hasNoPartInside(s, r));
      }
      if (inputs.polygonExcludesEntirelyInnerFeatures) {
        where.push(adapter.isNotEntirelyInside(s, r));
      }
      extra = `, ${distance} AS dist`;
      tail = `ORDER BY dist LIMIT ${params.add(inputs.count)}`;
    }

    const isNeighbour = process === 'nearestNeighbour';
    // Nur Inline-References haben eine fid-Spalte
    const refId = reference.kind === 'inline' ? 'r.fid' : 'NULL::text';
    const outSrid = OUT_CRS[inputs.outCoordRefSys] ?? 4326;
    const geometry = inputs.skipGeometry
      ? 'NULL'
      : `ST_AsGeoJSON(ST_Transform(m.geom, ${outSrid}), 9, 0)::json`;

    const rows: (Row & { dist?: number })[] = await this.dataSource.query(
      `WITH s AS MATERIALIZED (${subjectSql})
       SELECT s.fid AS subject_id, s.props AS subject_props,
              m.found, m.props, m.ref_id, ${geometry} AS geometry
              ${isNeighbour ? ', m.dist' : ''}
         FROM s
         JOIN LATERAL (
           SELECT true AS found, r.geom, r.props, ${refId} AS ref_id ${extra}
             FROM (${referenceSql}) r
            WHERE ${where.length ? where.join(' AND ') : 'true'}
            ${tail}
         ) m ON true
        ORDER BY s.ord ${isNeighbour ? ', m.dist' : ''}`,
      params.values,
    );

    return rows.map((row) =>
      this.toMatch(
        row,
        reference.kind === 'collection' ? reference.id : undefined,
        inputs.outCoordRefSys,
        isNeighbour ? { [DB_DIST_NAME]: row.dist } : {},
      ),
    );
  }

  /** Ein Reference-Objekt je Treffer, mit der ID des passenden Subjects. */
  private toMatch(
    row: Row,
    topic: string | undefined,
    crs: string | undefined,
    extra: Record<string, unknown>,
  ) {
    // Collections: ID aus den freigegebenen Attributen
    const id =
      row.ref_id ?? row.props?.objid ?? row.props?.gml_id ?? row.props?.id;
    const attribution = topic
      ? (this.generalService.getSourceForIdentifier(topic)?.attribution ??
        this.generalService.identifierAttributionMap.get(topic))
      : undefined;
    // JSON-FG: Geometrien außerhalb von CRS84 stehen in "place"
    const projected = crs !== undefined && OUT_CRS[crs] !== 4326;

    return {
      type: 'Feature',
      ...(id != null ? { id: String(id) } : {}),
      properties: {
        ...row.props,
        ...extra,
        ...(topic ? { __topic: topic } : {}),
        ...(attribution ? { __attribution: attribution } : {}),
      },
      geometry: projected ? null : row.geometry,
      ...(projected ? { place: row.geometry } : {}),
      appropriateSubject: [row.subject_id],
    };
  }

  private async values(
    subject: ResolvedOperand,
    reference: ResolvedOperand,
    { inputs }: ExecuteRequest,
  ) {
    const id = (reference as { id: string }).id;
    const adapter = this.generalService.getDbAdapter();
    const features = [];

    for (const source of this.generalService.getMultipleDBNamesForIdentifier(
      id,
    )) {
      const params = new Params();
      const subjectSql = this.relation(subject, source.srid, params, true);
      const value = adapter.getValueAtFeature(
        { raw: true, value: 's.geom' },
        { raw: true, value: `r.${DB_GRID_DATA_NAME}` },
        this.generalService.getDecimalPlaces(id, source),
      );

      const rows: (Row & { value: number })[] = await this.dataSource.query(
        `WITH s AS MATERIALIZED (${subjectSql})
         SELECT s.fid AS subject_id, s.props AS subject_props,
                (r.${DB_GRID_DATA_NAME} IS NOT NULL) AS found,
                ${value} AS value
           FROM s
           LEFT JOIN ${source.source} r
             ON ST_Intersects(s.geom, r.${DB_GRID_DATA_NAME})
          ORDER BY s.ord`,
        params.values,
      );

      features.push(
        ...rows.map((row) =>
          this.toFeature(
            { ...row, props: {}, geometry: null },
            id,
            inputs.outCoordRefSys,
            row.found
              ? {
                  [DB_HEIGHT_NAME]: row.value,
                  [SOURCE_NAME_PROPERTY]: source.name,
                }
              : { [SOURCE_NAME_PROPERTY]: source.name },
            source,
          ),
        ),
      );
    }
    return features;
  }

  // ---------- Antwort ----------

  private toFeature(
    row: Row,
    topic: string | undefined,
    crs: string | undefined,
    extra: Record<string, unknown>,
    source = topic
      ? this.generalService.getSourceForIdentifier(topic)
      : undefined,
  ) {
    const metadata = topic
      ? this.generalService.identifierValueMetadataMap.get(topic)
      : undefined;
    const attribution =
      source?.attribution ??
      this.generalService.identifierAttributionMap.get(topic);
    const unit = source?.unit ?? metadata?.unit;
    const verticalDatum = source?.verticalDatum ?? metadata?.verticalDatum;
    const decimalPlaces = topic
      ? this.generalService.getDecimalPlaces(topic, source)
      : undefined;
    // JSON-FG: Geometrien außerhalb von CRS84 stehen in "place"
    const projected = crs !== undefined && OUT_CRS[crs] !== 4326;

    return {
      type: 'Feature',
      geometry: projected ? null : row.geometry,
      ...(projected ? { place: row.geometry } : {}),
      properties: {
        ...(row.found ? row.props : { NO_RESULT: 'No result to request' }),
        ...extra,
        __subjectId: row.subject_id,
        __subjectProperties: row.subject_props,
        ...(topic ? { __topic: topic } : {}),
        ...(unit ? { __unit: unit } : {}),
        ...(verticalDatum ? { __verticalDatum: verticalDatum } : {}),
        ...(decimalPlaces !== undefined
          ? { __decimalPlaces: decimalPlaces }
          : {}),
        ...(attribution ? { __attribution: attribution } : {}),
      },
    };
  }
}

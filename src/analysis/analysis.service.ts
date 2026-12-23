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
import { GeoJSONFeatureDto } from '../general/dto/geo-json.dto';
import { GeneralService } from '../general/general.service';
import { TransformService } from '../transform/transform.service';
import { Source, SupportedTopics } from '../general/general.interface';
import {
  GeometryValidatedEndpoint,
  validateGeometryTypes,
} from '../general/geometry-type-validation';
import { normalizeEsriCollection } from './esri-json';
import {
  CRS84,
  ESRI_JSON_F,
  EsriCollection,
  ExecuteRequest,
  InlineFeature,
  Operand,
  OUT_CRS,
  toArray,
  wantsEsri,
} from './execute-request';
import {
  InlineCollection,
  JSON_FG_CORE,
  LAT_LON_CRS_URIS,
  normalizeInlineCollection,
} from './json-fg';

const DEFAULT_ANALYSIS_SRID = 25833;
const MAX_SUBJECT_FEATURES = 1000;

type ResolvedOperand =
  | {
      kind: 'inline';
      features: InlineFeature[];
      srid: number;
      flipAxes: boolean;
    }
  | { kind: 'collection'; id: string };

type Row = {
  subject_id: string;
  subject_props: Record<string, unknown>;
  found: boolean | null;
  props: Record<string, unknown> | null;
  geometry: object | null;
  place: object | null;
  ref_id?: string | null;
};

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
    private readonly transformService: TransformService,
  ) {}

  async execute(processId: string, request: ExecuteRequest) {
    if (!(processId in this.generalService.methodeTopicSupport)) {
      throw new NotFoundException(`Unknown process '${processId}'`);
    }
    const process = processId as GeometryValidatedEndpoint &
      keyof SupportedTopics;

    const subjects = toArray(request.inputs.subject).map((operand) =>
      this.resolve(operand, 'subject'),
    );
    const references = toArray(request.inputs.reference).map((operand) =>
      this.resolve(operand, 'reference'),
    );
    this.assertValid(process, subjects, references, request);

    try {
      const subjectCount = await this.checkSubjects(process, subjects);

      const features = [];
      for (const reference of references) {
        features.push(
          ...(process === 'valuesAtPoint'
            ? await this.values(subjects, reference, request)
            : await this.vector(process, subjects, reference, request)),
        );
      }

      const crs = request.inputs.outCoordRefSys ?? CRS84;
      if (wantsEsri(request)) return this.toEsriFeatureSet(features, crs);

      return {
        type: 'FeatureCollection',
        conformsTo: [JSON_FG_CORE],
        coordRefSys: crs,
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

  private resolve(
    operand: Operand,
    label: 'subject' | 'reference',
  ): ResolvedOperand {
    if ('value' in operand && operand.f === ESRI_JSON_F) {
      return {
        kind: 'inline',
        ...normalizeEsriCollection(
          operand.value as EsriCollection,
          label,
          this.transformService,
        ),
      };
    }
    if ('value' in operand) {
      return {
        kind: 'inline',
        ...normalizeInlineCollection(
          operand.value as unknown as InlineCollection,
          label,
        ),
      };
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
    subjects: ResolvedOperand[],
    references: ResolvedOperand[],
    { inputs }: ExecuteRequest,
  ): void {
    for (const reference of references) {
      for (const subject of subjects) {
        this.generalService.assertDataTypes(
          process,
          subject.kind === 'collection' ? subject.id : null,
          reference.kind === 'collection' ? reference.id : null,
        );
      }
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
    }

    for (const operand of [...subjects, ...references]) {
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

    const subjectIds = subjects.flatMap((subject) =>
      subject.kind === 'inline'
        ? subject.features.flatMap((f) => (f.id !== undefined ? [f.id] : []))
        : [],
    );
    const duplicate = subjectIds.find((id, i) => subjectIds.indexOf(id) !== i);
    if (duplicate !== undefined) {
      throw new BadRequestException(
        `Subject ids must be unique, '${String(duplicate)}' is used more than once`,
      );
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
      subjects.some(
        (subject) =>
          subject.kind !== 'inline' ||
          subject.features.some((f) => f.geometry?.type !== 'Polygon'),
      )
    ) {
      throw new BadRequestException(
        'Polygon exclusion requires inline Polygon subjects',
      );
    }
  }

  private async checkSubjects(
    process: string,
    subjects: ResolvedOperand[],
  ): Promise<number> {
    let total = 0;
    for (const subject of subjects) {
      if (subject.kind === 'inline') {
        total += subject.features.length;
        continue;
      }
      const { source } = this.vectorSource(subject.id);
      const [result] = await this.dataSource.query(
        `SELECT count(*)::int AS n,
                bool_and(ST_GeometryType(g) = 'ST_Point') AS points
           FROM (SELECT ${DB_GEOMETRY_NAME} AS g FROM ${source}
                  LIMIT ${MAX_SUBJECT_FEATURES + 1}) x`,
      );
      if (process === 'valuesAtPoint' && !result.points) {
        throw new BadRequestException('valuesAtPoint requires point subjects');
      }
      total += result.n;
    }
    if (total > MAX_SUBJECT_FEATURES) {
      throw new BadRequestException(
        `At most ${MAX_SUBJECT_FEATURES} subject features are allowed in total`,
      );
    }
    return total;
  }

  private propsSql(id: string): string {
    const fields =
      this.generalService.identifierAllowedAttributesMap.get(id) ?? [];
    if (fields.includes('*')) return `to_jsonb(t) - '${DB_GEOMETRY_NAME}'`;
    return `jsonb_build_object(${fields.map((f) => `'${f}', t.${f}`).join(', ')})`;
  }

  private geometrySql(geom: string, inputs: ExecuteRequest['inputs']) {
    if (inputs.skipGeometry) return { geometry: 'NULL', place: 'NULL' };

    const json = (g: string) => `ST_AsGeoJSON(${g}, 9, 0)::json`;
    const crs = inputs.outCoordRefSys ?? CRS84;
    const geometry = json(`ST_Transform(${geom}, 4326)`);
    if (crs === CRS84) return { geometry, place: 'NULL' };

    let placeGeom = `ST_Transform(${geom}, ${OUT_CRS[crs]})`;
    if (LAT_LON_CRS_URIS.has(crs)) {
      placeGeom = `ST_FlipCoordinates(${placeGeom})`;
    }
    return { geometry, place: json(placeGeom) };
  }

  private relation(
    operand: ResolvedOperand,
    srid: number,
    params: Params,
    withOrder: boolean,
    index = 0,
  ): string {
    if (operand.kind === 'inline') {
      const input = `ST_SetSRID(ST_GeomFromGeoJSON(f.value->'geometry'), ${operand.srid})`;
      const geom = operand.flipAxes ? `ST_FlipCoordinates(${input})` : input;
      const generated = index > 0 ? `__ID_${index}_` : '__ID_';
      return `
        SELECT f.ord,
               COALESCE(f.value->>'id', '${generated}' || (f.ord - 1)) AS fid,
               ST_Transform(${geom}, ${srid}) AS geom,
               COALESCE(f.value->'properties', '{}'::jsonb) AS props
          FROM jsonb_array_elements(${params.add(JSON.stringify(operand.features))}::jsonb)
               WITH ORDINALITY AS f(value, ord)`;
    }

    const source = this.vectorSource(operand.id);
    const geom =
      source.srid === srid
        ? `t.${DB_GEOMETRY_NAME}`
        : `ST_Transform(t.${DB_GEOMETRY_NAME}, ${srid})`;
    const inner = `SELECT ${geom} AS geom, ${this.propsSql(operand.id)} AS props
                     FROM ${source.source} t`;
    if (!withOrder) return inner;

    return `SELECT row_number() OVER () AS ord,
                   ${params.add(operand.id)}::text || '/' || COALESCE(
                     p.props->>'objid', p.props->>'gml_id', p.props->>'id',
                     (row_number() OVER ())::text) AS fid,
                   p.geom, p.props
              FROM (${inner}) p`;
  }

  private subjectRelation(
    subjects: ResolvedOperand[],
    srid: number,
    params: Params,
  ): string {
    return subjects
      .map(
        (subject, index) =>
          `SELECT ${index} AS grp, x.* FROM (${this.relation(subject, srid, params, true, index)}) x`,
      )
      .join('\n UNION ALL \n');
  }

  private async vector(
    process: GeometryValidatedEndpoint,
    subjects: ResolvedOperand[],
    reference: ResolvedOperand,
    request: ExecuteRequest,
  ) {
    const { inputs } = request;
    const adapter = this.generalService.getDbAdapter();
    const firstSubjectCollection = subjects.find(
      (subject) => subject.kind === 'collection',
    );
    const srid =
      reference.kind === 'collection'
        ? this.vectorSource(reference.id).srid
        : firstSubjectCollection?.kind === 'collection'
          ? this.vectorSource(firstSubjectCollection.id).srid
          : DEFAULT_ANALYSIS_SRID;

    const params = new Params();
    const subjectSql = this.subjectRelation(subjects, srid, params);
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
    const refId = reference.kind === 'inline' ? 'r.fid' : 'NULL::text';
    const { geometry, place } = this.geometrySql('m.geom', inputs);

    const rows: (Row & { dist?: number })[] = await this.dataSource.query(
      `WITH s AS MATERIALIZED (${subjectSql})
       SELECT s.fid AS subject_id, s.props AS subject_props,
              m.found, m.props, m.ref_id,
              ${geometry} AS geometry, ${place} AS place
              ${isNeighbour ? ', m.dist' : ''}
         FROM s
         JOIN LATERAL (
           SELECT true AS found, r.geom, r.props, ${refId} AS ref_id ${extra}
             FROM (${referenceSql}) r
            WHERE ${where.length ? where.join(' AND ') : 'true'}
            ${tail}
         ) m ON true
        ORDER BY s.grp, s.ord ${isNeighbour ? ', m.dist' : ''}`,
      params.values,
    );

    return rows.map((row) =>
      this.toMatch(
        row,
        reference.kind === 'collection' ? reference.id : undefined,
        isNeighbour ? { [DB_DIST_NAME]: row.dist } : {},
      ),
    );
  }

  private toMatch(
    row: Row,
    topic: string | undefined,
    extra: Record<string, unknown>,
  ) {
    const id =
      row.ref_id ?? row.props?.objid ?? row.props?.gml_id ?? row.props?.id;
    const attribution = topic
      ? (this.generalService.getSourceForIdentifier(topic)?.attribution ??
        this.generalService.identifierAttributionMap.get(topic))
      : undefined;

    return {
      type: 'Feature',
      ...(id != null ? { id: String(id) } : {}),
      properties: {
        ...row.props,
        ...extra,
        ...(topic ? { __topic: topic } : {}),
        ...(attribution ? { __attribution: attribution } : {}),
      },
      geometry: row.geometry,
      place: row.place,
      appropriateSubject: [row.subject_id],
    };
  }

  private async values(
    subjects: ResolvedOperand[],
    reference: ResolvedOperand,
    request: ExecuteRequest,
  ) {
    const { inputs } = request;
    const id = (reference as { id: string }).id;
    const adapter = this.generalService.getDbAdapter();
    const { geometry, place } = this.geometrySql('s.geom', inputs);
    const features = [];

    for (const source of this.generalService.getMultipleDBNamesForIdentifier(
      id,
    )) {
      const params = new Params();
      const subjectSql = this.subjectRelation(subjects, source.srid, params);
      const value = adapter.getValueAtFeature(
        { raw: true, value: 's.geom' },
        { raw: true, value: `r.${DB_GRID_DATA_NAME}` },
        this.generalService.getDecimalPlaces(id, source),
      );

      const rows: (Row & { value: number })[] = await this.dataSource.query(
        `WITH s AS MATERIALIZED (${subjectSql})
         SELECT s.fid AS subject_id, s.props AS subject_props,
                (r.${DB_GRID_DATA_NAME} IS NOT NULL) AS found,
                ${value} AS value,
                ${geometry} AS geometry, ${place} AS place
           FROM s
           LEFT JOIN ${source.source} r
             ON ST_Intersects(s.geom, r.${DB_GRID_DATA_NAME})
          ORDER BY s.grp, s.ord`,
        params.values,
      );

      features.push(
        ...rows.map((row) =>
          this.toFeature(
            { ...row, props: {} },
            id,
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

  private toEsriFeatureSet(
    features: Array<{
      id?: string;
      geometry: object | null;
      properties: Record<string, unknown>;
      appropriateSubject?: string[];
    }>,
    crs: string,
  ) {
    const epsg = OUT_CRS[crs];
    const geometryTypes = new Set(
      features.flatMap((f) =>
        f.geometry ? [(f.geometry as { type: string }).type] : [],
      ),
    );

    const input = features.map((feature) => ({
      type: 'Feature',
      geometry: feature.geometry,
      properties: {
        ...feature.properties,
        ...(feature.id !== undefined ? { id: feature.id } : {}),
        ...(feature.appropriateSubject
          ? { appropriateSubject: feature.appropriateSubject[0] }
          : {}),
      },
    })) as unknown as GeoJSONFeatureDto[];

    const esriTypes: Record<string, string> = {
      Point: 'esriGeometryPoint',
      LineString: 'esriGeometryPolyline',
      Polygon: 'esriGeometryPolygon',
    };

    return {
      ...(geometryTypes.size === 1
        ? { geometryType: esriTypes[[...geometryTypes][0]] }
        : {}),
      spatialReference: { wkid: epsg },
      features: this.transformService.convertGeoJSONToEsriJSON({ input, epsg }),
    };
  }

  private toFeature(
    row: Row,
    topic: string | undefined,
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

    return {
      type: 'Feature',
      geometry: row.geometry,
      place: row.place,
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

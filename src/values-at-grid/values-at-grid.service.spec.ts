import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ValuesAtGridService } from './values-at-grid.service';
import { GeneralService } from '../general/general.service';
import { TransformService } from '../transform/transform.service';
import { PostgresService } from '../general/adapter/postgres.service';
import {
  MAX_DECIMAL_PLACES,
  MAX_LINE_LENGTH_METERS,
} from '../general/general.constants';

function makeFakeQueryBuilder() {
  const params: Record<string, unknown> = {};
  let sql = '';
  const qb: any = {
    select: jest.fn().mockImplementation((e: string) => {
      sql += ` SELECT ${e}`;
      return qb;
    }),
    addSelect: jest.fn().mockImplementation((e: string) => {
      sql += ` , ${e}`;
      return qb;
    }),
    from: jest.fn().mockImplementation((source: any, alias?: string) => {
      const subQuery =
        typeof source === 'string'
          ? source
          : (source?.getQuery?.() ?? '<subquery>');

      sql += ` FROM (${subQuery}) ${alias ?? ''}`;
      return qb;
    }),
    andWhere: jest.fn().mockImplementation((e: string) => {
      sql += ` AND ${e}`;
      return qb;
    }),
    createQueryBuilder: jest
      .fn()
      .mockImplementation(() => makeFakeQueryBuilder()),
    setParameter: jest.fn().mockImplementation((n: string, v: unknown) => {
      params[n] = v;
      return qb;
    }),
    setParameters: jest
      .fn()
      .mockImplementation((p: Record<string, unknown>) => {
        Object.assign(params, p);
        return qb;
      }),
    getQuery: jest.fn().mockImplementation(() => sql),
    getParameters: jest.fn().mockImplementation(() => params),
  };
  return qb;
}

describe('ValuesAtGridService – geometry type handling', () => {
  let service: ValuesAtGridService;
  let dataSource: DataSource;
  let generalService: Partial<GeneralService>;
  let transformService: Partial<TransformService>;
  let capturedQb: any;

  const sources = [
    { name: 'gelaendehoehe_dgm', source: 'ga.dgm_r', srid: 25833 },
    { name: 'oberflaechenhoehe_dom', source: 'ga.dom_r', srid: 25833 },
  ];

  function buildRequest(geometry: any) {
    return {
      topics: ['hoehe_r'],
      inputGeometries: [{ type: 'Feature', geometry, properties: {} }],
      outputFormat: 'geojson',
      returnGeometry: false,
      outSRS: 4326,
    };
  }

  beforeEach(() => {
    capturedQb = undefined;
    dataSource = {
      createQueryBuilder: jest
        .fn()
        .mockImplementation(() => makeFakeQueryBuilder()),

      query: jest.fn().mockResolvedValue([
        {
          is_valid: true,
          reason: 'Valid Geometry',
          length_meters: 100,
          version: '3.5.0',
        },
      ]),
    } as unknown as DataSource;

    generalService = {
      getDbAdapter: jest.fn().mockReturnValue(new PostgresService()),
      dynamicValidation: jest.fn().mockResolvedValue(true),
      getAndSetGeoID: jest.fn().mockReturnValue('feature-0'),
      identifierAllowedAttributesMap: new Map([['hoehe_r', []]]),
      getMultipleDBNamesForIdentifier: jest.fn().mockReturnValue(sources),
      getDecimalPlaces: GeneralService.prototype.getDecimalPlaces,
      identifierValueMetadataMap: new Map(),
      calculateMethode: jest.fn().mockImplementation(async (_args, qb) => {
        capturedQb = qb;
        return [];
      }),
    } as unknown as GeneralService;

    transformService = {
      normalizeInputGeometries: jest.fn().mockImplementation((geoms) => geoms),
    } as unknown as TransformService;

    service = new ValuesAtGridService(
      dataSource,
      generalService as GeneralService,
      transformService as TransformService,
    );
  });

  it('uses ST_Value/ST_Intersects for a Point, without touching the line profile SQL', async () => {
    await service.handleRequest(
      buildRequest({ type: 'Point', coordinates: [13.78, 51.03] }) as any,
    );
    const sql = capturedQb.getQuery();
    expect(sql).toMatch(/ST_Value/i);
    expect(sql).not.toMatch(/ST_LineInterpolatePoint/i);
    expect(sql).not.toMatch(/ST_SummaryStats/i);
  });

  it('uses per-point lookups via the spatial index for a LineString', async () => {
    await service.handleRequest(
      buildRequest({
        type: 'LineString',
        coordinates: [
          [13.78, 51.03],
          [13.79, 51.04],
        ],
      }) as any,
    );
    const sql = capturedQb.getQuery();
    expect(sql).toMatch(/ST_LineInterpolatePoint/i);
    expect(sql).toMatch(/sample_points/i);
    expect(sql).toMatch(/point_values/i);
    expect(sql).toMatch(/ST_Value/i);
    expect(sql).toMatch(/'mean',\s*AVG\(value\)/i);
  });

  it('uses the polygon value stats (ST_Union, ST_Clip, ST_SummaryStats) for a Polygon', async () => {
    await service.handleRequest(
      buildRequest({
        type: 'Polygon',
        coordinates: [
          [
            [13.78, 51.03],
            [13.79, 51.03],
            [13.79, 51.04],
            [13.78, 51.03],
          ],
        ],
      }) as any,
    );
    const sql = capturedQb.getQuery();
    expect(sql).toMatch(/ST_Transform/i);
    expect(sql).toMatch(/ST_Intersects/i);
    expect(sql).toMatch(/ST_Clip/i);
    expect(sql).toMatch(/ST_SummaryStatsAgg/i);

    expect(sql).toMatch(/ga\.dgm_r/i);
    expect(sql).toMatch(/ga\.dom_r/i);

    expect(sql).toMatch(/'min',\s*\(stats\)\.min/i);
    expect(sql).toMatch(/'max',\s*\(stats\)\.max/i);
    expect(sql).toMatch(/'sum',\s*\(stats\)\.sum/i);
    expect(sql).toMatch(/'mean',\s*\(stats\)\.mean/i);
    expect(sql).toMatch(/'stddev',\s*\(stats\)\.stddev/i);

    expect(sql).toMatch(/'count',\s*total_count/i);
    expect(sql).toMatch(/'countWithValue',\s*count_with_value/i);
    expect(sql).toMatch(
      /'countNoValue',\s*total_count\s*-\s*count_with_value/i,
    );

    expect(sql).toMatch(
      /ST_Count\(\s*ST_Clip\(\s*ST_AddBand\(\s*ST_MakeEmptyRaster\(/i,
    );
    expect(sql).toMatch(/ST_SummaryStatsAgg\(rast,\s*1,\s*true\)/i);

    expect(dataSource.query).toHaveBeenCalledWith(
      expect.stringMatching(/ST_IsValid/i),
      expect.any(Array),
    );
  });

  it('rejects unsupported geometry types (e.g. MultiPolygon) with a 400 error', async () => {
    await expect(
      service.handleRequest(
        buildRequest({
          type: 'MultiPolygon',
          coordinates: [],
        }) as any,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects a null geometry with a 400 error', async () => {
    await expect(
      service.handleRequest(buildRequest(null) as any),
    ).rejects.toThrow(BadRequestException);
  });

  it('builds one sub-query per source (dgm + dom) for a Point request', async () => {
    await service.handleRequest(
      buildRequest({
        type: 'Point',
        coordinates: [13.78, 51.03],
      }) as any,
    );
    const sql = capturedQb.getQuery();
    expect(sql).toMatch(/ga\.dgm_r/i);
    expect(sql).toMatch(/ga\.dom_r/i);
  });

  it('builds one sub-query per source (dgm + dom) for a LineString request', async () => {
    await service.handleRequest(
      buildRequest({
        type: 'LineString',
        coordinates: [
          [13.78, 51.03],
          [13.79, 51.04],
        ],
      }) as any,
    );
    const sql = capturedQb.getQuery();
    expect(sql).toMatch(/ga\.dgm_r/i);
    expect(sql).toMatch(/ga\.dom_r/i);
  });

  it('builds one sub-query per source (dgm + dom) for a Polygon request', async () => {
    await service.handleRequest(
      buildRequest({
        type: 'Polygon',
        coordinates: [
          [
            [13.78, 51.03],
            [13.79, 51.03],
            [13.79, 51.04],
            [13.78, 51.03],
          ],
        ],
      }) as any,
    );
    const sql = capturedQb.getQuery();
    expect(sql).toMatch(/ga\.dgm_r/i);
    expect(sql).toMatch(/ga\.dom_r/i);
  });
  it('rejects a LineString longer than the maximum with a 400 error', async () => {
    (dataSource.query as jest.Mock).mockResolvedValue([
      { length_meters: MAX_LINE_LENGTH_METERS + 1 },
    ]);
    await expect(
      service.handleRequest(
        buildRequest({
          type: 'LineString',
          coordinates: [
            [13.0, 51.0],
            [14.0, 51.0],
          ],
        }) as any,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('validates a Polygon once per feature, not once per topic', async () => {
    await service.handleRequest({
      ...buildRequest({
        type: 'Polygon',
        coordinates: [
          [
            [13.78, 51.03],
            [13.79, 51.03],
            [13.79, 51.04],
            [13.78, 51.03],
          ],
        ],
      }),
      topics: ['hoehe_r', 'hoehe_r'],
    } as any);
    const validationCalls = (dataSource.query as jest.Mock).mock.calls.filter(
      ([sql]) => /ST_IsValid/i.test(sql),
    );
    expect(validationCalls).toHaveLength(1);
  });

  it('returns line profile coordinates in the requested outSRS', () => {
    const sql = new PostgresService().getLineValueProfile(
      { raw: true, value: ':f' },
      { raw: true, value: ':d' },
      'ga.dgm_r',
      25833,
      4326,
    );
    expect(sql).toMatch(/ST_Transform\(sp\.pt, 4326\)/);
  });

  describe('decimalPlaces', () => {
    const point = { raw: true as const, value: 'pt' };
    const raster = { raw: true as const, value: 'rast' };

    describe('getValueAtFeature', () => {
      const adapter = new PostgresService();
      it('does not round without decimalPlaces', () => {
        expect(adapter.getValueAtFeature(point, raster)).toBe(
          'ST_value(rast, pt)',
        );
      });
      it('rounds to the configured number of places', () => {
        expect(adapter.getValueAtFeature(point, raster, 2)).toBe(
          'ROUND((ST_value(rast, pt))::numeric, 2)::double precision',
        );
      });
      it('treats 0 as configured, not as missing', () => {
        expect(adapter.getValueAtFeature(point, raster, 0)).toContain(
          '::numeric, 0)',
        );
      });
      it.each([[-1], [1.5], [NaN], [MAX_DECIMAL_PLACES + 1]])(
        'rejects %p',
        (value) => {
          expect(() => adapter.getValueAtFeature(point, raster, value)).toThrow(
            'decimalPlaces must be an integer',
          );
        },
      );
    });

    describe('configuration', () => {
      const configure = (
        topicLevel: number | undefined,
        sourceLevels: Array<number | undefined>,
      ) => {
        (
          generalService.getMultipleDBNamesForIdentifier as jest.Mock
        ).mockReturnValue(
          sources.map((s, i) => ({ ...s, decimalPlaces: sourceLevels[i] })),
        );
        (generalService as any).identifierValueMetadataMap = new Map(
          topicLevel === undefined
            ? []
            : [['hoehe_r', { decimalPlaces: topicLevel }]],
        );
      };
      // Places of every ROUND(..., n) in the generated SQL, in order.
      const placesIn = (sql: string) =>
        [...sql.matchAll(/::numeric, (\d+)\)::double precision/g)].map((m) =>
          Number(m[1]),
        );
      const pointGeom = { type: 'Point', coordinates: [13.78, 51.03] };

      it('does not round when nothing is configured', async () => {
        configure(undefined, [undefined, undefined]);
        await service.handleRequest(buildRequest(pointGeom) as any);
        expect(placesIn(capturedQb.getQuery())).toEqual([]);
      });
      it('uses the topic level when the source has none', async () => {
        configure(2, [undefined, undefined]);
        await service.handleRequest(buildRequest(pointGeom) as any);
        expect(placesIn(capturedQb.getQuery())).toEqual([2, 2]);
      });
      it('a source value overrides the topic value', async () => {
        configure(1, [3, undefined]);
        await service.handleRequest(buildRequest(pointGeom) as any);
        expect(placesIn(capturedQb.getQuery())).toEqual([3, 1]);
      });
      it('a source value of 0 overrides the topic value', async () => {
        configure(2, [0, undefined]);
        await service.handleRequest(buildRequest(pointGeom) as any);
        expect(placesIn(capturedQb.getQuery())).toEqual([0, 2]);
      });
      it('rounds valueStats and valueProfile of a LineString', async () => {
        configure(2, [undefined, undefined]);
        await service.handleRequest(
          buildRequest({
            type: 'LineString',
            coordinates: [
              [13.78, 51.03],
              [13.79, 51.04],
            ],
          }) as any,
        );
        const places = placesIn(capturedQb.getQuery());
        expect(places.length).toBeGreaterThan(0);
        expect(new Set(places)).toEqual(new Set([2]));
      });
      it('rounds valueStats of a Polygon', async () => {
        configure(2, [undefined, undefined]);
        await service.handleRequest(
          buildRequest({
            type: 'Polygon',
            coordinates: [
              [
                [13.78, 51.03],
                [13.79, 51.03],
                [13.79, 51.04],
                [13.78, 51.03],
              ],
            ],
          }) as any,
        );
        const places = placesIn(capturedQb.getQuery());
        expect(places.length).toBeGreaterThan(0);
        expect(new Set(places)).toEqual(new Set([2]));
      });
    });
  });
});

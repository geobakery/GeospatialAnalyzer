import { DataSource } from 'typeorm';
import { ValuesAtPointService } from './values-at-point.service';
import { GeneralService } from '../general/general.service';
import { TransformService } from '../transform/transform.service';
import { PostgresService } from '../general/adapter/postgres.service';
import { MAX_DECIMAL_PLACES } from '../general/general.constants';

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
      sql += ` FROM (${typeof source === 'string' ? source : '<subquery>'}) ${alias ?? ''}`;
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

describe('ValuesAtPointService', () => {
  let service: ValuesAtPointService;
  let dataSource: DataSource;
  let generalService: Partial<GeneralService>;
  let transformService: Partial<TransformService>;
  let capturedQb: any;

  const sources = [
    { name: 'gelaendehoehe_dgm', source: 'ga.dgm_r', srid: 25833 },
    { name: 'oberflaechenhoehe_dom', source: 'ga.dom_r', srid: 25833 },
  ];

  const buildRequest = (geometry: any) => ({
    topics: ['hoehe_r'],
    inputGeometries: [{ type: 'Feature', geometry, properties: {} }],
    outputFormat: 'geojson',
    returnGeometry: false,
    outSRS: 4326,
  });

  beforeEach(() => {
    capturedQb = undefined;

    dataSource = {
      createQueryBuilder: jest.fn(() => makeFakeQueryBuilder()),
    } as unknown as DataSource;

    generalService = {
      getDbAdapter: jest.fn().mockReturnValue(new PostgresService()),
      getDecimalPlaces: GeneralService.prototype.getDecimalPlaces,
      dynamicValidation: jest.fn().mockResolvedValue(true),
      getAndSetGeoID: jest.fn().mockReturnValue('feature-0'),
      identifierAllowedAttributesMap: new Map([['hoehe_r', []]]),
      identifierValueMetadataMap: new Map(),
      getMultipleDBNamesForIdentifier: jest.fn().mockReturnValue(sources),
      calculateMethode: jest.fn().mockImplementation(async (_args, qb) => {
        capturedQb = qb;
        return [];
      }),
    };

    transformService = {
      normalizeInputGeometries: jest.fn().mockImplementation((geoms) => geoms),
    } as unknown as TransformService;

    service = new ValuesAtPointService(
      dataSource,
      generalService as GeneralService,
      transformService as TransformService,
    );
  });

  it('builds one sub-query per source (dgm + dom) for a Point request', async () => {
    await service.handleRequest(
      buildRequest({
        type: 'Point',
        coordinates: [13.78, 51.03],
      }) as any,
    );
    const sql = capturedQb.getQuery();
    expect(sql).toMatch(/gelaendehoehe_dgm/);
    expect(sql).toMatch(/oberflaechenhoehe_dom/);
  });

  describe('decimalPlaces_eachGeometry', () => {
    const point = { raw: true as const, value: 'pt' };
    const raster = { raw: true as const, value: 'rast' };
    let adapter: PostgresService;

    beforeEach(() => {
      adapter = new PostgresService();
    });

    describe('getValueAtFeature', () => {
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
      it('accepts the maximum', () => {
        expect(
          adapter.getValueAtFeature(point, raster, MAX_DECIMAL_PLACES),
        ).toContain(`::numeric, ${MAX_DECIMAL_PLACES})`);
      });
      it.each([
        [-1],
        [1.5],
        [NaN],
        ['2' as unknown as number],
        [MAX_DECIMAL_PLACES + 1],
      ])('rejects %p', (value) => {
        expect(() => adapter.getValueAtFeature(point, raster, value)).toThrow(
          'decimalPlaces must be an integer',
        );
      });
    });
  });

  describe('decimalPlaces configuration', () => {
    const configure = (
      topicLevel: number | undefined,
      sourceLevels: Array<number | undefined>,
    ) => {
      (
        generalService.getMultipleDBNamesForIdentifier as jest.Mock
      ).mockReturnValue(
        sources.map((s, i) => ({
          ...s,
          decimalPlaces: sourceLevels[i],
        })),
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

    const point = { type: 'Point', coordinates: [13.78, 51.03] };

    it('does not round when nothing is configured', async () => {
      configure(undefined, [undefined, undefined]);
      await service.handleRequest(buildRequest(point) as any);
      expect(placesIn(capturedQb.getQuery())).toEqual([]);
    });

    it('uses the topic level when the source has none', async () => {
      configure(2, [undefined, undefined]);
      await service.handleRequest(buildRequest(point) as any);
      expect(placesIn(capturedQb.getQuery())).toEqual([2, 2]);
    });

    it('a source value overrides the topic value', async () => {
      configure(1, [3, undefined]);
      await service.handleRequest(buildRequest(point) as any);
      expect(placesIn(capturedQb.getQuery())).toEqual([3, 1]);
    });

    it('a source value of 0 overrides the topic value instead of falling back', async () => {
      configure(2, [0, undefined]);
      await service.handleRequest(buildRequest(point) as any);
      expect(placesIn(capturedQb.getQuery())).toEqual([0, 2]);
    });
  });
});

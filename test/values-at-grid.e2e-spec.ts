import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';

import { setUpOpenAPIAndValidation } from '../src/app-init';
import { GeneralModule } from '../src/general/general.module';
import { DB_VALUE_NAME } from '../src/general/general.constants';
import { GeneralService } from '../src/general/general.service';
import { TransformModule } from '../src/transform/transform.module';
import { ValuesAtGridController } from '../src/values-at-grid/values-at-grid.controller';
import { ValuesAtGridService } from '../src/values-at-grid/values-at-grid.service';
import {
  GET,
  HEADERS_JSON,
  POST,
  TOPIC_URL,
  URL_START,
  VAlUES_AT_GRID,
  VALUES_AT_GRID_URL,
} from './common/constants';
import {
  getGeoJSONFeatureFromResponse,
  resultIsGeoJSONFeatureWithoutGeometry,
  testStatus200,
  topicTest,
} from './common/test';
import { getGeoJSONFeature } from './common/testDataPreparer';
import { createE2eTestModules } from './helpers/database.helper';
import { ValuesAtGridParameterDto } from '../src/general/dto/parameter.dto';
import { GeoJSONPoint } from '../src/general/dto/geo-geometry.dto';

let dataSource: DataSource;
let adapter: any;
let source: { name: string; source: string; srid: number };

const TEST_POINT = [13.865, 51.0642] as unknown as GeoJSONPoint['coordinates'];

// Value of `decimalPlaces` configured for the topic 'hoehe_r' in topic.json.
const CONFIGURED_DECIMAL_PLACES = 2;

const hasAtMostDecimals = (value: number, decimals: number) =>
  Number(value.toFixed(decimals)) === value;

const run = async (expression: string, from = ''): Promise<unknown> => {
  const [row] = await dataSource.query(
    `SELECT ${expression} AS result ${from}`,
  );
  return row.result;
};

const valuesAtGridRaw = async (places?: number) => {
  const point = `ST_Transform(
    'SRID=4326;POINT(13.865 51.0642)'::text,
    ${source.srid}
  )`;

  const expression = adapter.getValueAtFeature(
    { raw: true, value: point },
    { raw: true, value: 'rast' },
    places,
  );

  return Number(
    await run(
      expression,
      `FROM ${source.source}
       WHERE ST_Intersects(rast, ${point})
       LIMIT 1`,
    ),
  );
};

const expectRoundedTo = (
  rounded: number,
  reference: number,
  decimals: number,
) => {
  expect(typeof rounded).toBe('number');
  expect(hasAtMostDecimals(rounded, decimals)).toBe(true);
  expect(Math.abs(rounded - reference)).toBeLessThanOrEqual(
    0.5 * 10 ** -decimals + 1e-6,
  );
};

describe('ValuesAtGridController (e2e)', () => {
  let app: NestFastifyApplication;
  let valueReference: number;

  const postGeoJSON = (payload: ValuesAtGridParameterDto) =>
    app.inject({
      method: POST,
      url: URL_START + VALUES_AT_GRID_URL,
      payload,
      headers: HEADERS_JSON,
    });

  const expectFeatureWithoutGeometry = (feature: any) => {
    expect(feature.type).toBe('Feature');
    expect(feature.geometry).toBeNull();
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [ValuesAtGridController],
      imports: [...createE2eTestModules(), GeneralModule, TransformModule],
      providers: [ValuesAtGridService],
    }).compile();

    app = moduleFixture.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );

    await setUpOpenAPIAndValidation(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    dataSource = app.get(DataSource);

    const generalService = app.get(GeneralService);
    adapter = generalService.adapter;
    source = generalService.getMultipleDBNamesForIdentifier('hoehe_r')[0];

    valueReference = await valuesAtGridRaw();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('GET topics', () => {
    it('returns status 200', async () => {
      const result = await app.inject({
        method: GET,
        url: URL_START + VALUES_AT_GRID_URL + TOPIC_URL,
      });

      await testStatus200('/GET Topics', result);
    });

    it('returns value metadata including decimalPlaces and attribution', async () => {
      const result = await app.inject({
        method: GET,
        url: URL_START + VALUES_AT_GRID_URL + TOPIC_URL,
      });

      await testStatus200('/GET Topics metadata', result);

      const topics = JSON.parse(result.payload);
      const topic = topics.find((item: any) =>
        item.identifiers.includes('hoehe_r'),
      );

      expect(topic).toBeDefined();
      expect(topic.valueMetadata).toMatchObject({
        unit: 'm',
        decimalPlaces: CONFIGURED_DECIMAL_PLACES,
        verticalDatum: 'DHHN2016',
      });
      expect(topic.attribution).toHaveLength(2);
    });
  });

  describe('decimalPlaces rounding in the database', () => {
    it('has data for the test point', () => {
      expect(typeof valueReference).toBe('number');
      expect(Number.isFinite(valueReference)).toBe(true);
    });

    describe.each([0, 1, 2, 3])('with %i decimal places', (places: number) => {
      it('rounds the value at a point', async () => {
        expectRoundedTo(await valuesAtGridRaw(places), valueReference, places);
      });
    });
  });

  describe('Point input', () => {
    it('returns values for both configured sources without geometry', async () => {
      const input = await getGeoJSONFeature({
        topics: ['hoehe_r'],
        returnGeometry: false,
        fixGeometry: {
          type: 'Point',
          coordinates: TEST_POINT,
        },
      });

      const result = await postGeoJSON(input);

      await testStatus200('/POST ValuesAtGrid without geometry', result);

      const features = await getGeoJSONFeatureFromResponse(result);

      expect(features).toHaveLength(2);

      await topicTest(VAlUES_AT_GRID, features[0], 'hoehe_r');
      await topicTest(VAlUES_AT_GRID, features[1], 'hoehe_r');

      await resultIsGeoJSONFeatureWithoutGeometry(result);
    });

    it('returns the expected metadata for both sources', async () => {
      const input = await getGeoJSONFeature({
        topics: ['hoehe_r'],
        returnGeometry: false,
        fixGeometry: {
          type: 'Point',
          coordinates: TEST_POINT,
        },
      });

      const result = await postGeoJSON(input);

      await testStatus200('/POST ValuesAtGrid metadata', result);

      const features = await getGeoJSONFeatureFromResponse(result);

      expect(features).toHaveLength(2);

      const expectedSources = [
        {
          name: 'gelaendehoehe_dgm',
          attribution: {
            name: 'GeoSN',
            url: 'https://geomis.sachsen.de/geomis-client/?lang=de#/datasets/iso/a3dba5b2-0118-4d76-ab78-ba656a1b489e',
          },
        },
        {
          name: 'oberflaechenhoehe_dom',
          attribution: {
            name: 'GeoSN',
            url: 'https://geomis.sachsen.de/geomis-client/?lang=de#/datasets/iso/587d9a32-07ed-42dd-a207-3d0dfef7917c',
          },
        },
      ];

      for (const expected of expectedSources) {
        const feature = features.find(
          (item: any) => item.properties.__name === expected.name,
        );

        expect(feature).toBeDefined();
        expectFeatureWithoutGeometry(feature);

        const properties = feature.properties;

        expect(properties.__topic).toBe('hoehe_r');
        expect(properties.__unit).toBe('m');
        expect(properties.__verticalDatum).toBe('DHHN2016');
        expect(properties.__decimalPlaces).toBe(CONFIGURED_DECIMAL_PLACES);
        expect(properties.__attribution).toEqual([expected.attribution]);

        expect(properties.__requestParams).toMatchObject({
          returnGeometry: false,
          outputFormat: 'geojson',
        });

        expect(properties.__geoProperties).toMatchObject({
          name: 'testname',
          test: 9,
        });

        expect(properties.__geoProperties.__geometryIdentifier__).toBeDefined();
      }
    });

    it('rounds the values to the configured decimalPlaces', async () => {
      const input = await getGeoJSONFeature({
        topics: ['hoehe_r'],
        returnGeometry: false,
        fixGeometry: {
          type: 'Point',
          coordinates: TEST_POINT,
        },
      });

      const result = await postGeoJSON(input);

      await testStatus200('/POST ValuesAtGrid rounding', result);

      const features = await getGeoJSONFeatureFromResponse(result);

      expect(features).toHaveLength(2);

      for (const feature of features as any[]) {
        const value = feature.properties[DB_VALUE_NAME] as number;

        expect(typeof value).toBe('number');
        expect(hasAtMostDecimals(value, CONFIGURED_DECIMAL_PLACES)).toBe(true);
      }

      // The first source of the topic is the one used for the reference value.
      const referenceFeature = (features as any[]).find(
        (item) => item.properties.__name === source.name,
      );

      expect(referenceFeature).toBeDefined();
      expectRoundedTo(
        referenceFeature.properties[DB_VALUE_NAME],
        valueReference,
        CONFIGURED_DECIMAL_PLACES,
      );
    });

    it('preserves the existing response structure for Point requests', async () => {
      const payload: ValuesAtGridParameterDto = {
        topics: ['hoehe_r'],
        inputGeometries: [
          {
            type: 'Feature',
            geometry: {
              type: 'Point',
              coordinates: [13.7795, 51.0303],
            },
            properties: {},
          },
        ],
        outputFormat: 'geojson',
        returnGeometry: false,
        outSRS: 4326,
      };

      const result = await postGeoJSON(payload);

      await testStatus200('/POST valuesAtGrid Point regression', result);

      const features = JSON.parse(result.payload) as any[];

      expect(features).toHaveLength(2);

      for (const feature of features) {
        expectFeatureWithoutGeometry(feature);
        expect(feature.properties?.[DB_VALUE_NAME]).toBeDefined();
        expect(feature.properties?.__profile).toBeUndefined();
        expect(feature.properties?.__stats).toBeUndefined();
      }
    });
  });

  describe('LineString input', () => {
    it('returns a value profile and statistics for both sources', async () => {
      const payload: ValuesAtGridParameterDto = {
        topics: ['hoehe_r'],
        inputGeometries: [
          {
            type: 'Feature',
            geometry: {
              type: 'LineString',
              coordinates: [
                [13.786, 51.063],
                [13.786, 51.06305],
              ],
            },
            properties: {},
          },
        ],
        outputFormat: 'geojson',
        returnGeometry: false,
        outSRS: 4326,
      };

      const result = await postGeoJSON(payload);

      await testStatus200('/POST valuesAtGrid LineString', result);

      const features = JSON.parse(result.payload) as any[];

      expect(features).toHaveLength(2);

      for (const feature of features) {
        expectFeatureWithoutGeometry(feature);

        const profile = feature.properties?.valueProfile;
        const stats = feature.properties?.valueStats;

        expect(profile).toBeDefined();
        expect(stats).toBeDefined();

        expect(Array.isArray(profile)).toBe(true);
        expect(profile.length).toBeGreaterThanOrEqual(2);

        const points = profile;

        expect(stats.count).toBe(points.length);

        expect(stats.countWithValue + stats.countNoValue).toBe(stats.count);

        for (const key of ['min', 'max', 'mean', 'sum']) {
          expect(typeof stats[key]).toBe('number');
        }

        expect(stats.min).toBeLessThanOrEqual(stats.mean);
        expect(stats.mean).toBeLessThanOrEqual(stats.max);

        const indices = points.map((point: { index: number }) => point.index);

        expect(indices).toEqual([...indices].sort((a, b) => a - b));
      }

      expect(
        features.map((feature) => feature.properties.__name).sort(),
      ).toEqual(['gelaendehoehe_dgm', 'oberflaechenhoehe_dom'].sort());
    });

    it('rejects a LineString longer than the maximum with status 400', async () => {
      const result = await postGeoJSON({
        topics: ['hoehe_r'],
        inputGeometries: [
          {
            type: 'Feature',
            geometry: {
              type: 'LineString',
              coordinates: [
                [13.0, 51.0],
                [14.0, 51.0],
              ],
            },
            properties: {},
          },
        ],
        outputFormat: 'geojson',
        returnGeometry: false,
        outSRS: 4326,
      } as ValuesAtGridParameterDto);
      expect(result.statusCode).toBe(400);
    });
  });

  describe('Request validation', () => {
    it('rejects unsupported geometry types with status 400', async () => {
      const payload = {
        topics: ['hoehe_r'],
        inputGeometries: [
          {
            type: 'Feature',
            geometry: {
              type: 'MultiPolygon',
              coordinates: [] as number[][],
            },
            properties: {},
          },
        ],
        outputFormat: 'geojson',
        returnGeometry: false,
        outSRS: 4326,
      };

      const result = await app.inject({
        method: POST,
        url: URL_START + VALUES_AT_GRID_URL,
        payload,
        headers: HEADERS_JSON,
      });

      expect(result.statusCode).toBe(400);
    });

    it('rejects GeoJSON output with an SRS other than WGS 84', async () => {
      const payload: ValuesAtGridParameterDto = {
        inputGeometries: [],
        outputFormat: 'geojson',
        outSRS: 12345,
        returnGeometry: false,
        topics: ['kreis_f'],
      };

      const result = await postGeoJSON(payload);

      expect(result.statusCode).toBe(400);
    });

    it('rejects unsupported topics', async () => {
      const payload: ValuesAtGridParameterDto = {
        topics: ['unknown_topic'],
        inputGeometries: [
          {
            type: 'Feature',
            geometry: {
              type: 'Point',
              coordinates: TEST_POINT,
            },
            properties: {},
          },
        ],
        outputFormat: 'geojson',
        returnGeometry: false,
        outSRS: 4326,
      };

      const result = await postGeoJSON(payload);

      expect(result.statusCode).toBe(400);
    });
  });

  describe('coordinates in outSRS', () => {
    it('returns min/max locations in the requested outSRS', async () => {
      const result = await app.inject({
        method: POST,
        url: URL_START + VALUES_AT_GRID_URL,
        headers: HEADERS_JSON,
        payload: {
          inputGeometries: [
            {
              geometry: {
                rings: [
                  [
                    [414418, 5653903],
                    [414560, 5653903],
                    [414560, 5654100],
                    [414418, 5654100],
                    [414418, 5653903],
                  ],
                ],
                spatialReference: { wkid: 25833 },
              },
              attributes: {},
            },
          ],
          topics: ['hoehe_r'],
          returnGeometry: false,
          outputFormat: 'esrijson',
          outSRS: 25833,
        },
      });
      expect(result.statusCode).toBe(200);
      for (const feature of JSON.parse(result.payload) as any[]) {
        const { minLocations, maxLocations } = feature.attributes.valueStats;
        expect(minLocations.length).toBeGreaterThan(0);
        for (const [x, y] of [...minLocations, ...maxLocations]) {
          expect(x).toBeGreaterThan(100000);
          expect(y).toBeGreaterThan(5000000);
        }
      }
    });
  });

  describe('decimalPlaces for LineString and Polygon', () => {
    const NUMERIC_STATS = ['min', 'max', 'sum', 'mean', 'stddev'];
    const post = (geometry: object) =>
      postGeoJSON({
        topics: ['hoehe_r'],
        inputGeometries: [{ type: 'Feature', geometry, properties: {} }],
        outputFormat: 'geojson',
        returnGeometry: false,
        outSRS: 4326,
      } as ValuesAtGridParameterDto);

    it('rounds valueProfile and valueStats of a LineString', async () => {
      const result = await post({
        type: 'LineString',
        coordinates: [
          [13.786, 51.063],
          [13.786, 51.06305],
        ],
      });
      expect(result.statusCode).toBe(200);
      for (const feature of JSON.parse(result.payload) as any[]) {
        const { valueStats, valueProfile } = feature.properties;
        const values = valueProfile
          .map((p: { value: number | null }) => p.value)
          .filter((v: number | null) => v !== null);
        expect(values.length).toBeGreaterThan(0);
        values.forEach((v: number) =>
          expect(hasAtMostDecimals(v, CONFIGURED_DECIMAL_PLACES)).toBe(true),
        );
        NUMERIC_STATS.forEach((key) =>
          expect(
            hasAtMostDecimals(valueStats[key], CONFIGURED_DECIMAL_PLACES),
          ).toBe(true),
        );
      }
    });

    it('rounds valueStats of a Polygon', async () => {
      const result = await post({
        type: 'Polygon',
        coordinates: [
          [
            [13.786, 51.062],
            [13.788, 51.062],
            [13.788, 51.063],
            [13.786, 51.063],
            [13.786, 51.062],
          ],
        ],
      });
      expect(result.statusCode).toBe(200);
      for (const feature of JSON.parse(result.payload) as any[]) {
        const stats = feature.properties.valueStats;
        expect(stats.countWithValue).toBeGreaterThan(0);
        NUMERIC_STATS.forEach((key) =>
          expect(hasAtMostDecimals(stats[key], CONFIGURED_DECIMAL_PLACES)).toBe(
            true,
          ),
        );
      }
    });
  });
});

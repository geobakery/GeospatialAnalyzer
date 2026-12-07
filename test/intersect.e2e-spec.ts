import { HttpStatus } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, TestingModule } from '@nestjs/testing';
import { setUpOpenAPIAndValidation } from '../src/app-init';
import { createE2eTestModules } from './helpers/database.helper';
import { EsriPolygonDto } from '../src/general/dto/esri-geometry.dto';
import { EsriJsonDto } from '../src/general/dto/esri-json.dto';
import {
  GeoJSONLineString,
  GeoJSONPoint,
  GeoJSONPolygon,
} from '../src/general/dto/geo-geometry.dto';
import { IntersectParameterDto } from '../src/general/dto/parameter.dto';
import { GeneralModule } from '../src/general/general.module';
import { IntersectController } from '../src/intersect/intersect.controller';
import { IntersectService } from '../src/intersect/intersect.service';
import { TransformModule } from '../src/transform/transform.module';
import {
  GET,
  HEADERS_JSON,
  INTERSECT,
  INTERSECT_URL,
  POST,
  TOPIC_URL,
  URL_START,
} from './common/constants';
import {
  getESRISONFeatureFromResponse,
  getGeoJSONFeatureFromResponse,
  resultIsGeoJSONFeatureWithGeometry,
  resultIsGeoJSONFeatureWithoutGeometry,
  testStatus200,
  topicTest,
} from './common/test';
import {
  getEsriJSONFeature,
  getGeoJSONFeature,
} from './common/testDataPreparer';

describe('IntersectController (e2e)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [IntersectController],
      imports: [...createE2eTestModules(), GeneralModule, TransformModule],
      providers: [IntersectService],
    }).compile();

    app = moduleFixture.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    await setUpOpenAPIAndValidation(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('/GET Topics', async () => {
    const result = await app.inject({
      method: GET,
      url: URL_START + INTERSECT_URL + TOPIC_URL,
    });
    await testStatus200('/GET Topics', result);
  });

  it('/POST Intersect with geometry', async () => {
    const input = await getGeoJSONFeature({
      topics: ['kreis_f'],
      returnGeometry: true,
    });
    const result = await app.inject({
      method: POST,
      url: URL_START + INTERSECT_URL,
      payload: input,
      headers: HEADERS_JSON,
    });
    const implName = '/POST Intersect without geometry';
    await testStatus200(implName, result);

    const geoJSON = await getGeoJSONFeatureFromResponse(result);
    expect(geoJSON.length).toBe(1);
    await topicTest(INTERSECT, geoJSON[0], 'kreis_f');
    await resultIsGeoJSONFeatureWithGeometry(result, 'Polygon');
  });

  it('/POST Intersect without geometry', async () => {
    const result = await app.inject({
      method: POST,
      url: URL_START + INTERSECT_URL,
      payload: getGeoJSONFeature({}),
      headers: HEADERS_JSON,
    });
    const implName = '/POST Intersect without geometry';
    await testStatus200(implName, result);
    await resultIsGeoJSONFeatureWithoutGeometry(result);
  });

  it('/POST Intersect with duplicate topics', async () => {
    const input = getGeoJSONFeature({
      topics: ['kreis_f', 'kreis_f'],
    });

    const result = await app.inject({
      method: POST,
      url: URL_START + INTERSECT_URL,
      payload: input,
      headers: HEADERS_JSON,
    });

    expect(result.statusCode).toBe(HttpStatus.BAD_REQUEST);
  });

  it('/POST Intersect with aliased topic', async () => {
    const input = getGeoJSONFeature({
      topics: ['sn_kreis_f', 'kreis_f'],
    });

    const result = await app.inject({
      method: POST,
      url: URL_START + INTERSECT_URL,
      payload: input,
      headers: HEADERS_JSON,
    });
    const implName = '/POST Intersect with aliased topic';
    await testStatus200(implName, result);

    const geoJsonArray = await getGeoJSONFeatureFromResponse(result);
    expect(geoJsonArray).toHaveLength(2);
    expect(geoJsonArray).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          properties: expect.objectContaining({
            __topic: 'sn_kreis_f',
          }),
        }),
        expect.objectContaining({
          properties: expect.objectContaining({
            __topic: 'kreis_f',
          }),
        }),
      ]),
    );
  });

  it('/POST Intersect custom without geometry', async () => {
    const input = await getGeoJSONFeature({
      topics: ['kreis_f', 'land_f'],
      returnGeometry: false,
      fixGeometry: {
        type: 'Point',
        coordinates: [13.746, 51.0629],
      },
    });
    const result = await app.inject({
      method: POST,
      url: URL_START + INTERSECT_URL,
      payload: input,
      headers: HEADERS_JSON,
    });
    const implName = '/POST Intersect custom without geometry';
    await testStatus200(implName, result);

    // test if there is an answer for both topics
    const geojsonArray = await getGeoJSONFeatureFromResponse(result);
    expect(geojsonArray.length === 2);
    const verwKreisGeoJSON = geojsonArray[0];
    const verwLandGeoJSON = geojsonArray[1];

    // test kreis response
    expect(verwKreisGeoJSON.geometry === null).toBeTruthy();
    expect(verwKreisGeoJSON.type).toBe('Feature');

    const props = verwKreisGeoJSON.properties;
    expect(props['name']).toBe('Kreisfreie Stadt Dresden');
    expect(props['__topic']).toBe('kreis_f');

    const geoProps = props['__geoProperties'];
    const requestProps = props['__requestParams'];
    expect(requestProps['returnGeometry']).toBe(false);
    expect(requestProps['outputFormat']).toBe('geojson');

    expect(geoProps['name']).toBe('testname');
    expect(geoProps['test']).toBe(9);
    expect(geoProps['__geometryIdentifier__']).toBeDefined();

    // test land response
    expect(verwLandGeoJSON.geometry === null).toBeTruthy();
    expect(verwLandGeoJSON.type).toBe('Feature');

    const propsLand = verwLandGeoJSON.properties;
    expect(propsLand['name']).toBe('Sachsen');
    expect(propsLand['__topic']).toBe('land_f');

    const geoPropsLand = propsLand['__geoProperties'];
    const requestPropsLand = propsLand['__requestParams'];
    expect(requestPropsLand['returnGeometry']).toBe(false);
    expect(requestPropsLand['outputFormat']).toBe('geojson');

    expect(geoPropsLand['name']).toBe('testname');
    expect(geoPropsLand['test']).toBe(9);
    expect(geoPropsLand['__geometryIdentifier__']).toBeDefined();
  });

  it('/POST Intersect custom with geometry', async () => {
    const input = await getGeoJSONFeature({
      topics: ['gemeinde_f'],
      returnGeometry: true,
      fixGeometry: {
        type: 'Point',
        coordinates: [13.75, 51.07],
      },
    });
    const result = await app.inject({
      method: POST,
      url: URL_START + INTERSECT_URL,
      payload: input,
      headers: HEADERS_JSON,
    });
    const implName = '/POST Intersect custom with geometry';
    await testStatus200(implName, result);

    const geojsonArray = await getGeoJSONFeatureFromResponse(result);
    expect(geojsonArray.length).toBe(1);
    const verwGemGeoJSON = geojsonArray[0];

    // test kreis response
    expect(verwGemGeoJSON.geometry !== null).toBeTruthy();
    expect(verwGemGeoJSON.type).toBe('Feature');

    const props = verwGemGeoJSON.properties;
    expect(props['name']).toBe('Stadt Dresden');
    expect(props['__topic']).toBe('gemeinde_f');

    const geoProps = props['__geoProperties'];
    const requestProps = props['__requestParams'];
    expect(requestProps['returnGeometry']).toBe(true);
    expect(requestProps['outputFormat']).toBe('geojson');

    expect(geoProps['name']).toBe('testname');
    expect(geoProps['test']).toBe(9);
    expect(geoProps['__geometryIdentifier__']).toBeDefined();

    // test geometry
    const geo = verwGemGeoJSON.geometry;
    expect(geo.type).toBe('Polygon');
    if (geo.type !== 'Polygon')
      throw new Error('Unreachable error, just for TypeScript type narrowing');

    expect(geo.coordinates.length).toBeGreaterThan(0);
    const coordinates = geo.coordinates;
    expect(geo.coordinates.length).toBeGreaterThan(0);
    const coord = coordinates[0];
    expect(coord.length).toBeGreaterThan(0);
    const singleCoordinate = coord[0];
    // check approx. x and y coordinates
    expect(singleCoordinate.length).toBe(2);
    expect(singleCoordinate[0]).toBeGreaterThan(13);
    expect(singleCoordinate[0]).toBeLessThan(14);
    expect(singleCoordinate[1]).toBeGreaterThan(50);
    expect(singleCoordinate[1]).toBeLessThan(52);
  });

  it('/POST Intersect with esri input and output', async () => {
    const input = getEsriJSONFeature({
      returnGeometry: true,
      outputFormat: 'esrijson',
      topics: ['kreis_f'],
    });
    const result = await app.inject({
      method: POST,
      url: URL_START + INTERSECT_URL,
      payload: input,
      headers: HEADERS_JSON,
    });
    const implName = '/POST Intersect custom with geometry';
    await testStatus200(implName, result);

    // test if there is an answer for both topics
    const esrijsonArray = await getESRISONFeatureFromResponse(result);
    expect(esrijsonArray.length).toBe(1);
    const verwEsri = esrijsonArray[0];

    // test kreis response
    expect(verwEsri.geometry).toBeDefined();
    expect(verwEsri.attributes).toBeDefined();

    const props = verwEsri.attributes;
    expect(props['name']).toBe('Kreisfreie Stadt Dresden');
    expect(props['__topic']).toBe('kreis_f');

    const geoProps = props['__geoProperties'];
    const requestProps = props['__requestParams'];
    expect(requestProps['returnGeometry']).toBe(true);
    expect(requestProps['outSRS']).toBe(25833);
    expect(requestProps['outputFormat']).toBe('esrijson');

    expect(geoProps['name']).toBe('testname');
    expect(geoProps['test']).toBe(9);
    expect(geoProps['__geometryIdentifier__']).toBeDefined();

    // test geometry
    const geo = verwEsri.geometry;
    expect(geo.spatialReference).toBeDefined();
    expect(geo.spatialReference.wkid).toBeDefined();
    expect(geo.spatialReference.wkid).toBe(25833);
    expect((geo as EsriPolygonDto).rings).toBeDefined();
    const coordinates = (geo as EsriPolygonDto).rings;
    expect(coordinates).toEqual(
      expect.arrayContaining([
        expect.arrayContaining([expect.arrayContaining([expect.any(Number)])]),
      ]),
    );
  });

  it('/POST Intersect with esri input and geojson output', async () => {
    const input = getEsriJSONFeature({
      returnGeometry: true,
      outputFormat: 'geojson',
      outSRS: 4326,
      topics: ['kreis_f'],
    });
    const result = await app.inject({
      method: POST,
      url: URL_START + INTERSECT_URL,
      payload: input,
      headers: HEADERS_JSON,
    });
    const implName = '/POST Intersect custom with geometry';
    await testStatus200(implName, result);

    const geojsonArray = await getGeoJSONFeatureFromResponse(result);
    expect(geojsonArray.length).toBe(1);
    const verwGemGeoJSON = geojsonArray[0];

    // test kreis response
    expect(verwGemGeoJSON.geometry !== null).toBeTruthy();
    expect(verwGemGeoJSON.type).toBe('Feature');

    const props = verwGemGeoJSON.properties;
    expect(props['name']).toBe('Kreisfreie Stadt Dresden');
    expect(props['__topic']).toBe('kreis_f');

    const geoProps = props['__geoProperties'];
    const requestProps = props['__requestParams'];
    expect(requestProps['returnGeometry']).toBe(true);
    expect(requestProps['outputFormat']).toBe('geojson');

    expect(geoProps['name']).toBe('testname');
    expect(geoProps['test']).toBe(9);
    expect(geoProps['__geometryIdentifier__']).toBeDefined();

    // test geometry
    const geo = verwGemGeoJSON.geometry;
    expect(geo.type).toBe('Polygon');
    if (geo.type !== 'Polygon')
      throw new Error('Unreachable error, just for TypeScript type narrowing');

    expect(geo.coordinates.length).toBeGreaterThan(0);
    const coordinates = geo.coordinates;
    expect(geo.coordinates.length).toBeGreaterThan(0);
    const coord = coordinates[0];
    expect(coord.length).toBeGreaterThan(0);
    const singleCoordinate = coord[0];
    // check approx. x and y coordinates
    expect(singleCoordinate.length).toBe(2);
    expect(singleCoordinate[0]).toBeGreaterThan(13);
    expect(singleCoordinate[0]).toBeLessThan(14);
    expect(singleCoordinate[1]).toBeGreaterThan(50);
    expect(singleCoordinate[1]).toBeLessThan(52);
  });

  it(`should reject GeoJSON output with any SRS other than WGS 84`, async () => {
    const payload: IntersectParameterDto = {
      inputGeometries: [],
      outputFormat: 'geojson',
      outSRS: 12345,
      returnGeometry: false,
      topics: ['kreis_f'],
    };

    const result = await app.inject({
      method: POST,
      url: URL_START + INTERSECT_URL,
      payload,
      headers: HEADERS_JSON,
    });

    expect(result.statusCode).toBe(400);
  });

  it('/POST Intersect: a 100m buffer intersects more Flurstücke than no buffer', async () => {
    const point: GeoJSONPoint = {
      type: 'Point',
      coordinates: [13.756, 51.029],
    };

    const inputWithoutBuffer = await getGeoJSONFeature({
      topics: ['flurstueck_f'],
      returnGeometry: false,
      fixGeometry: point,
    });
    const resultWithoutBuffer = await app.inject({
      method: POST,
      url: URL_START + INTERSECT_URL,
      payload: inputWithoutBuffer,
      headers: HEADERS_JSON,
    });
    expect(resultWithoutBuffer.statusCode).toBe(200);
    const withoutBuffer =
      await getGeoJSONFeatureFromResponse(resultWithoutBuffer);

    const inputWithBuffer = {
      ...(await getGeoJSONFeature({
        topics: ['flurstueck_f'],
        returnGeometry: false,
        fixGeometry: point,
      })),
      buffer: 100,
    };
    const resultWithBuffer = await app.inject({
      method: POST,
      url: URL_START + INTERSECT_URL,
      payload: inputWithBuffer,
      headers: HEADERS_JSON,
    });
    expect(resultWithBuffer.statusCode).toBe(200);
    const withBuffer = await getGeoJSONFeatureFromResponse(resultWithBuffer);
    expect(withBuffer.length).toBeGreaterThan(withoutBuffer.length);
  });

  describe('empty geometries', () => {
    it.each<[string, GeoJSONLineString | GeoJSONPolygon]>([
      ['a polygon with an empty ring', { type: 'Polygon', coordinates: [[]] }],
      ['a polygon without rings', { type: 'Polygon', coordinates: [] }],
      [
        'a line string without coordinates',
        { type: 'LineString', coordinates: [] },
      ],
      [
        'a line string with a single position',
        { type: 'LineString', coordinates: [[13.75, 51.07]] },
      ],
    ])('rejects GeoJSON %s with 400', async (_name, geometry) => {
      const result = await app.inject({
        method: POST,
        url: URL_START + INTERSECT_URL,
        payload: getGeoJSONFeature({ fixGeometry: geometry }),
        headers: HEADERS_JSON,
      });
      expect(result.statusCode).toBe(HttpStatus.BAD_REQUEST);
      expect(JSON.parse(result.payload).message).toBe('Invalid user input');
    });

    it.each<[string, EsriJsonDto['geometry']]>([
      ['no rings', { rings: [], spatialReference: { wkid: 25833 } }],
      ['an empty ring', { rings: [[]], spatialReference: { wkid: 25833 } }],
      ['no paths', { paths: [], spatialReference: { wkid: 25833 } }],
      ['an empty path', { paths: [[]], spatialReference: { wkid: 25833 } }],
    ])(
      'rejects an EsriJSON geometry with %s with 400',
      async (_name, geometry) => {
        const result = await app.inject({
          method: POST,
          url: URL_START + INTERSECT_URL,
          payload: getEsriJSONFeature({
            fixGeometry: [{ geometry, attributes: {} }],
          }),
          headers: HEADERS_JSON,
        });
        expect(result.statusCode).toBe(HttpStatus.BAD_REQUEST);
        expect(JSON.parse(result.payload).message).toBe('Invalid user input');
      },
    );
  });
});

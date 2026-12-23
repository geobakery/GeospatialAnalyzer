import { getSchemaPath } from '@nestjs/swagger';
import {
  GeoJSONLineString,
  GeoJSONPoint,
  GeoJSONPolygon,
} from '../general/dto/geo-geometry.dto';
import { GeoJSONFeatureDto } from '../general/dto/geo-json.dto';
import { SchemaObject } from '../general/types/swagger-schema';

export const CRS84 = 'http://www.opengis.net/def/crs/OGC/1.3/CRS84';
export const OUT_CRS: Record<string, number> = {
  [CRS84]: 4326,
  'http://www.opengis.net/def/crs/EPSG/0/4326': 4326,
  'http://www.opengis.net/def/crs/EPSG/0/4258': 4258,
  'http://www.opengis.net/def/crs/EPSG/0/25832': 25832,
  'http://www.opengis.net/def/crs/EPSG/0/25833': 25833,
  'http://www.opengis.net/def/crs/EPSG/0/3857': 3857,
};
export const GEO_JSON_MEDIA_TYPE = 'application/geo+json';
export const GEO_JSON_F = 'json';
export const ESRI_JSON_MEDIA_TYPE = 'application/json';
export const ESRI_JSON_F = 'esrijson';

export interface InlineOperand {
  value: {
    type: 'FeatureCollection';
    features: InlineFeature[];
    conformsTo?: string[];
    coordRefSys?: string;
  };
  mediaType?: typeof GEO_JSON_MEDIA_TYPE;
  f?: typeof GEO_JSON_F;
}

export interface InlineFeature extends Omit<GeoJSONFeatureDto, 'type'> {
  type: 'Feature';
  id?: string | number;
  place?: {
    type: string;
    coordinates: unknown[];
  };
  coordRefSys?: string;
}

export interface EsriCollection {
  features: Array<{
    geometry?: Record<string, unknown> | null;
    attributes?: Record<string, unknown> | null;
  }>;
  spatialReference?: { wkid?: number; latestWkid?: number };
}

export interface EsriOperand {
  value: EsriCollection;
  mediaType: typeof ESRI_JSON_MEDIA_TYPE;
  f: typeof ESRI_JSON_F;
}

export interface CollectionOperand {
  href: string;
  type?: string;
}

export type Operand = InlineOperand | EsriOperand | CollectionOperand;

export interface ExecuteRequest {
  inputs: {
    subject: Operand | Operand[];
    reference: Operand | Operand[];
    count?: number;
    maxDistanceToNeighbour?: number;
    minDistanceToNeighbour?: number;
    polygonExcludesInnerFeatures?: boolean;
    polygonExcludesEntirelyInnerFeatures?: boolean;
    outCoordRefSys?: string;
    skipGeometry?: boolean;
  };
  outputs?: { result?: { format?: { mediaType?: string; f?: string } } };
}

export function toArray<T>(value: T | T[]): T[] {
  return Array.isArray(value) ? value : [value];
}

export function wantsEsri(request: ExecuteRequest): boolean {
  return request.outputs?.result?.format?.f === ESRI_JSON_F;
}

function esriCollectionSchema(): SchemaObject {
  const spatialReference: SchemaObject = {
    type: 'object',
    properties: {
      wkid: { type: 'integer' },
      latestWkid: { type: 'integer' },
    },
  };
  const position: SchemaObject = {
    type: 'array',
    minItems: 2,
    items: { type: 'number' },
  };
  const geometry: SchemaObject = {
    anyOf: [
      {
        type: 'object',
        required: ['x', 'y'],
        properties: {
          x: { type: 'number' },
          y: { type: 'number' },
          spatialReference,
        },
      },
      {
        type: 'object',
        required: ['paths'],
        properties: {
          paths: {
            type: 'array',
            minItems: 1,
            items: { type: 'array', minItems: 2, items: position },
          },
          spatialReference,
        },
      },
      {
        type: 'object',
        required: ['rings'],
        properties: {
          rings: {
            type: 'array',
            minItems: 1,
            items: { type: 'array', minItems: 4, items: position },
          },
          spatialReference,
        },
      },
    ],
  };

  return {
    type: 'object',
    required: ['features'],
    properties: {
      spatialReference,
      features: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          required: ['geometry'],
          properties: {
            geometry,
            attributes: { type: 'object', nullable: true },
          },
        },
      },
    },
  };
}

function geometrySchema(): SchemaObject {
  return {
    anyOf: [
      { $ref: getSchemaPath(GeoJSONPoint) },
      { $ref: getSchemaPath(GeoJSONLineString) },
      { $ref: getSchemaPath(GeoJSONPolygon) },
    ],
  };
}

function geoJsonFeatureSchema(): SchemaObject {
  return {
    type: 'object',
    required: ['type', 'geometry'],
    additionalProperties: false,
    properties: {
      type: { type: 'string', enum: ['Feature'] },
      id: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      properties: { type: 'object', nullable: true },
      geometry: geometrySchema(),
    },
  };
}

function jsonFgCrsEnum(): string[] {
  return Object.keys(OUT_CRS).filter((crs) => crs !== CRS84);
}

function jsonFgFeatureSchema(): SchemaObject {
  return {
    type: 'object',
    required: ['type', 'place'],
    additionalProperties: false,
    properties: {
      type: { type: 'string', enum: ['Feature'] },
      id: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      properties: { type: 'object', nullable: true },
      geometry: { ...geometrySchema(), nullable: true },
      place: geometrySchema(),
      coordRefSys: { type: 'string', enum: jsonFgCrsEnum() },
    },
  };
}

function geoJsonCollectionSchema(): SchemaObject {
  return {
    type: 'object',
    required: ['type', 'features'],
    additionalProperties: false,
    properties: {
      type: { type: 'string', enum: ['FeatureCollection'] },
      features: {
        type: 'array',
        minItems: 1,
        items: geoJsonFeatureSchema(),
      },
    },
  };
}

function jsonFgCollectionSchema(): SchemaObject {
  return {
    type: 'object',
    required: ['type', 'conformsTo', 'coordRefSys', 'features'],
    additionalProperties: false,
    properties: {
      type: { type: 'string', enum: ['FeatureCollection'] },
      conformsTo: { type: 'array', minItems: 1, items: { type: 'string' } },
      coordRefSys: { type: 'string', enum: jsonFgCrsEnum() },
      features: {
        type: 'array',
        minItems: 1,
        items: jsonFgFeatureSchema(),
      },
    },
  };
}

export function executeRequestSchema(): SchemaObject {
  const operand: SchemaObject = {
    anyOf: [
      {
        type: 'object',
        required: ['value'],
        additionalProperties: false,
        properties: {
          mediaType: { type: 'string', enum: [GEO_JSON_MEDIA_TYPE] },
          f: { type: 'string', enum: [GEO_JSON_F] },
          value: {
            anyOf: [geoJsonCollectionSchema(), jsonFgCollectionSchema()],
          },
        },
      },
      {
        type: 'object',
        required: ['value', 'mediaType', 'f'],
        additionalProperties: false,
        properties: {
          mediaType: { type: 'string', enum: [ESRI_JSON_MEDIA_TYPE] },
          f: { type: 'string', enum: [ESRI_JSON_F] },
          value: esriCollectionSchema(),
        },
      },
      {
        type: 'object',
        required: ['href'],
        additionalProperties: false,
        properties: {
          href: { type: 'string' },
          type: { type: 'string', enum: ['application/geo+json'] },
        },
      },
    ],
  };

  const operands: SchemaObject = {
    anyOf: [operand, { type: 'array', minItems: 1, items: operand }],
  };

  return {
    type: 'object',
    required: ['inputs'],
    additionalProperties: false,
    properties: {
      inputs: {
        type: 'object',
        required: ['subject', 'reference'],
        additionalProperties: false,
        properties: {
          subject: operands,
          reference: operands,
          count: { type: 'integer', minimum: 1 },
          maxDistanceToNeighbour: { type: 'number', minimum: 0 },
          minDistanceToNeighbour: { type: 'number', minimum: 0 },
          polygonExcludesInnerFeatures: { type: 'boolean' },
          polygonExcludesEntirelyInnerFeatures: { type: 'boolean' },
          outCoordRefSys: { type: 'string', enum: Object.keys(OUT_CRS) },
          skipGeometry: { type: 'boolean' },
        },
      },
      outputs: {
        type: 'object',
        additionalProperties: false,
        properties: {
          result: {
            type: 'object',
            properties: {
              format: {
                anyOf: [
                  {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      mediaType: {
                        type: 'string',
                        enum: [GEO_JSON_MEDIA_TYPE],
                      },
                      f: { type: 'string', enum: [GEO_JSON_F] },
                    },
                  },
                  {
                    type: 'object',
                    required: ['mediaType', 'f'],
                    additionalProperties: false,
                    properties: {
                      mediaType: {
                        type: 'string',
                        enum: [ESRI_JSON_MEDIA_TYPE],
                      },
                      f: { type: 'string', enum: [ESRI_JSON_F] },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    },
  };
}

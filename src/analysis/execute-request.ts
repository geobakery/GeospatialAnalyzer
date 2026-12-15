import { getSchemaPath } from '@nestjs/swagger';
import {
  GeoJSONLineString,
  GeoJSONPoint,
  GeoJSONPolygon,
} from '../general/dto/geo-geometry.dto';
import { GeoJSONFeatureDto } from '../general/dto/geo-json.dto';
import { SchemaObject } from '../general/types/swagger-schema';

export const IN_OUT_CRS: Record<string, number> = {
  'http://www.opengis.net/def/crs/OGC/1.3/CRS84': 4326,
  'http://www.opengis.net/def/crs/EPSG/0/4326': 4326,
  'http://www.opengis.net/def/crs/EPSG/0/4258': 4258,
  'http://www.opengis.net/def/crs/EPSG/0/25832': 25832,
  'http://www.opengis.net/def/crs/EPSG/0/25833': 25833,
  'http://www.opengis.net/def/crs/EPSG/0/3857': 3857,
};

export interface InlineOperand {
  value: {
    type: 'FeatureCollection';
    features: InlineFeature[];
    conformsTo?: string[];
    coordRefSys?: string;
  };
  mediaType?: string;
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

export interface CollectionOperand {
  href: string;
  type?: string;
}

export type Operand = InlineOperand | CollectionOperand;

export interface ExecuteRequest {
  inputs: {
    subject: Operand;
    reference: Operand;
    count?: number;
    maxDistanceToNeighbour?: number;
    minDistanceToNeighbour?: number;
    polygonExcludesInnerFeatures?: boolean;
    polygonExcludesEntirelyInnerFeatures?: boolean;
    outCoordRefSys?: string;
    skipGeometry?: boolean;
  };
  outputs?: { result?: { format?: { mediaType?: string } } };
}

const JSON_FG_CORE =
  'http://www.opengis.net/spec/json-fg-1/1.0/conf/core';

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

function jsonFgFeatureSchema(): SchemaObject {
  return {
    type: 'object',
    required: ['type', 'place'],
    additionalProperties: false,
    properties: {
      type: { type: 'string', enum: ['Feature'] },
      id: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      properties: { type: 'object', nullable: true },
      geometry: {
        anyOf: [
          geometrySchema(),
          { type: 'null' },
        ],
      },
      place: geometrySchema(),
      coordRefSys: {
        type: 'string',
        enum: Object.keys(IN_OUT_CRS).filter(
          (crs) =>
            crs !==
            'http://www.opengis.net/def/crs/OGC/1.3/CRS84',
        ),
      },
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
      conformsTo: {
        type: 'array',
        minItems: 1,
        items: { type: 'string' },
      },
      coordRefSys: {
        type: 'string',
        enum: Object.keys(IN_OUT_CRS).filter(
          (crs) =>
            crs !==
            'http://www.opengis.net/def/crs/OGC/1.3/CRS84',
        ),
      },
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
          mediaType: {
            type: 'string',
            enum: ['application/geo+json'],
          },
          value: {
            anyOf: [
              geoJsonCollectionSchema(),
              jsonFgCollectionSchema(),
            ],
          },
        },
      },
      {
        type: 'object',
        required: ['href'],
        additionalProperties: false,
        properties: {
          href: { type: 'string' },
          type: {
            type: 'string',
            enum: ['application/geo+json'],
          },
        },
      },
    ],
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
          subject: operand,
          reference: operand,
          count: { type: 'integer', minimum: 1 },
          maxDistanceToNeighbour: { type: 'number', minimum: 0 },
          minDistanceToNeighbour: { type: 'number', minimum: 0 },
          polygonExcludesInnerFeatures: { type: 'boolean' },
          polygonExcludesEntirelyInnerFeatures: { type: 'boolean' },
          outCoordRefSys: {
            type: 'string',
            enum: Object.keys(IN_OUT_CRS),
          },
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
                type: 'object',
                properties: {
                  mediaType: {
                    type: 'string',
                    enum: ['application/geo+json'],
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}
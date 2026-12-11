import { getSchemaPath } from '@nestjs/swagger';
import {
  GeoJSONLineString,
  GeoJSONPoint,
  GeoJSONPolygon,
} from '../general/dto/geo-geometry.dto';
import { GeoJSONFeatureDto } from '../general/dto/geo-json.dto';
import { SchemaObject } from '../general/types/swagger-schema';

export const OUT_CRS: Record<string, number> = {
  'http://www.opengis.net/def/crs/OGC/1.3/CRS84': 4326,
  'http://www.opengis.net/def/crs/EPSG/0/25832': 25832,
  'http://www.opengis.net/def/crs/EPSG/0/25833': 25833,
  'http://www.opengis.net/def/crs/EPSG/0/3857': 3857,
};

export interface InlineOperand {
  value: { type: 'FeatureCollection'; features: InlineFeature[] };
  mediaType?: string;
}

export interface InlineFeature extends Omit<GeoJSONFeatureDto, 'type'> {
  type: 'Feature';
  id?: string | number;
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

/**
 * Wird von openapi-validator-middleware zur Eingabeprüfung genutzt.
 * Als Funktion, weil getSchemaPath erst im Decorator gebraucht wird.
 */
export function executeRequestSchema(): SchemaObject {
  const feature: SchemaObject = {
    type: 'object',
    required: ['type', 'geometry'],
    additionalProperties: false,
    properties: {
      type: { type: 'string', enum: ['Feature'] },
      id: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      properties: { type: 'object', nullable: true },
      geometry: {
        anyOf: [
          { $ref: getSchemaPath(GeoJSONPoint) },
          { $ref: getSchemaPath(GeoJSONLineString) },
          { $ref: getSchemaPath(GeoJSONPolygon) },
        ],
      },
    },
  };

  const operand: SchemaObject = {
    anyOf: [
      {
        type: 'object',
        required: ['value'],
        additionalProperties: false,
        properties: {
          mediaType: { type: 'string', enum: ['application/geo+json'] },
          value: {
            type: 'object',
            required: ['type', 'features'],
            additionalProperties: false,
            properties: {
              type: { type: 'string', enum: ['FeatureCollection'] },
              features: { type: 'array', minItems: 1, items: feature },
            },
          },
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
import { InternalServerErrorException } from '@nestjs/common';
import { ApiExtraModels, ApiProperty, getSchemaPath } from '@nestjs/swagger';
import { SchemaObject } from '../types/swagger-schema';
import { Type } from 'class-transformer';
import { outputFormatEnum } from '../general.constants';
import { GeospatialRequest } from '../general.service';
import { EsriJsonDto } from './esri-json.dto';
import { GeoJSONFeatureCollectionDto, GeoJSONFeatureDto } from './geo-json.dto';

/**
 * GeoJSON always uses WGS 84, so we want to prevent users from requesting
 * GeoJSON responses in any other SRS.
 *
 * Currently, NestJS does not allow to define schemas on the DTO classes itself.
 * As a workaround, use this {@link SchemaObject} and merge it into the schema
 * at the site of use of {@link ParameterDto}.
 *
 * @example Merging this SchemaObject with an actual ParameterDto SchemaObject
 * ```json
 * {
 *   // Both the actual DTO and the additional constraint must match
 *   allOf: [
 *     // The ParamaterDto-subtype you actually want to use
 *     { $ref: getSchemaPath(MyParameterDto) },
 *     // The additional outSRS/outputFormat validation
 *     SCHEMA_VALID_OUT_SRS,
 *   ],
 * }
 * ```
 */
export const SCHEMA_VALID_OUT_SRS: Readonly<SchemaObject> = {
  anyOf: [
    {
      properties: {
        outSRS: { type: 'number', enum: [4326] },
        outputFormat: { type: 'string', enum: ['geojson'] },
      },
    },
    {
      properties: {
        outputFormat: { type: 'string', enum: ['esrijson'] },
      },
    },
  ],
};

export const SCHEMA_VALID_RETURN_BUFFER_GEOMETRY: Readonly<SchemaObject> = {
  anyOf: [
    {
      properties: {
        returnBufferGeometry: { enum: [false] },
      },
    },
    {
      required: ['buffer'],
      properties: {
        buffer: { not: { enum: [0] } },
      },
    },
  ],
};

@ApiExtraModels(EsriJsonDto, GeoJSONFeatureDto, GeoJSONFeatureCollectionDto)
export class ParameterDto implements GeospatialRequest {
  @ApiProperty({
    description: 'the topic name to check for',
    example: ['kreis_f'],
    minItems: 1,
    uniqueItems: true,
  })
  topics: string[];

  @ApiProperty({
    anyOf: [
      {
        type: 'array',
        items: { $ref: getSchemaPath(EsriJsonDto) },
      },
      {
        type: 'array',
        items: { $ref: getSchemaPath(GeoJSONFeatureDto) },
      },
      {
        type: 'array',
        items: { $ref: getSchemaPath(GeoJSONFeatureCollectionDto) },
      },
      { $ref: getSchemaPath(GeoJSONFeatureCollectionDto) },
    ],
    description: 'the input geometry',
    example: [
      {
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [13.7795, 51.0303],
        },
        properties: {
          name: 'test_name',
        },
      },
    ],
  })
  @Type(({ object }) => {
    // Since GeoJSON and EsriJSON don't share a common discriminator property, we must manually inspect the input.

    // We accept homogenous arrays only, so looking at the first element suffices. Since we
    // also accept a single FeatureCollection, we normalize the argument to an array first
    const inputGeometry:
      | EsriJsonDto
      | GeoJSONFeatureDto
      | GeoJSONFeatureCollectionDto
      | undefined = [].concat(object.inputGeometries)?.[0];

    if (inputGeometry === undefined) return Array; // No geometries -> Type does not matter
    if (!('type' in inputGeometry)) return EsriJsonDto;
    if (inputGeometry.type === 'Feature') return GeoJSONFeatureDto;
    if (inputGeometry.type === 'FeatureCollection')
      return GeoJSONFeatureCollectionDto;

    // This is dead code, as long as the schema-based input validation works.
    throw new InternalServerErrorException(
      `Unexpected value for ${ParameterDto.name}.inputGeometries`,
    );
  })
  inputGeometries:
    | EsriJsonDto[]
    | GeoJSONFeatureDto[]
    | GeoJSONFeatureCollectionDto
    | GeoJSONFeatureCollectionDto[];

  @ApiProperty({
    enum: outputFormatEnum,
    example: 'geojson',
  })
  outputFormat: string;

  @ApiProperty({ example: false })
  returnGeometry: boolean;

  @ApiProperty({ example: 4326 })
  outSRS: number;
}

export const MAX_BUFFER_DISTANCE = 20000;

export class BufferParameterDto extends ParameterDto {
  @ApiProperty({
    required: false,
    type: Number,
    example: 100,
    description: 'Buffer distance around each input geometry in meters',
    minimum: 0,
    maximum: MAX_BUFFER_DISTANCE,
  })
  buffer?: number;

  @ApiProperty({
    required: false,
    default: false,
    description:
      'Return the calculated buffer geometry of the input geometry in the response',
    example: false,
  })
  returnBufferGeometry?: boolean;
}

export class IntersectParameterDto extends BufferParameterDto {}

export class NearestNeighbourParameterDto extends ParameterDto {
  @ApiProperty({ example: 3 })
  count: number;

  @ApiProperty({ example: 10000 })
  maxDistanceToNeighbour: number;

  @ApiProperty({
    required: false,
    type: Number,
    minimum: 0,
    example: 0,
    description:
      'Minimum distance in meters, inclusive (default 0). Closer features are excluded before count is applied. Must be less than maxDistanceToNeighbour. If greater than 0, polygonExcludesInnerFeatures and polygonExcludesEntirelyInnerFeatures cannot be used.',
  })
  minDistanceToNeighbour?: number;

  @ApiProperty({
    required: false,
    type: Boolean,
    example: false,
    description:
      'Only allowed for polygon input geometries. Excludes every feature that has a part inside the polygon. Cannot be combined with polygonExcludesEntirelyInnerFeatures.',
  })
  polygonExcludesInnerFeatures?: boolean;

  @ApiProperty({
    required: false,
    type: Boolean,
    example: false,
    description:
      'Only allowed for polygon input geometries. Excludes features that lie entirely inside the polygon. Cannot be combined with polygonExcludesInnerFeatures.',
  })
  polygonExcludesEntirelyInnerFeatures?: boolean;
}
export class ValuesAtPointParameterDto extends ParameterDto {
  @ApiProperty({
    example: ['hoehe_r'],
    description: 'the topic name to check for',
  })
  topics: string[];
}
export class WithinParameterDto extends BufferParameterDto {}

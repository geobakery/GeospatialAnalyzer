import { GeoJSONFeatureCollectionDto } from './dto/geo-json.dto';

export interface GeneralResponse {
  response: string;
}
export interface ErrorResponse {
  status: number;
  error: string;
}

export interface DBResponse {
  response: GeoJSONFeatureCollectionDto;
  id: string;
  topic: string;
}

/**
 * Update notice:
 * Please update {@link GeneralService.checkTopicDefinition} corresponding to topicDefinition
 */
export type DataType = 'vector' | 'grid';

export type topicDefinition = {
  identifiers: string[];
  title: string;
  __dataType__: DataType;
  description?: string;
  __attributes__?: string[];
  __supports__?: string[];
  __filterGroups__?: string[];
  /** Optional per-topic value metadata */
  __valueMetadata__?: {
    unit?: string;
    decimalPlaces?: number;
    verticalDatum?: string;
  };
  /** Optional per-topic attribution (list of data providers) */
  __attribution__?: Array<{ name?: string; url?: string }>;
} & ({ __source__: Source } | { __multipleSources__: Source[] });

export interface topicDefinitionOutside {
  identifiers: string[];
  title: string;
  description?: string;
  supports?: string[];
  attributes?: string[];
  valueMetadata?: {
    unit?: string;
    decimalPlaces?: number;
    verticalDatum?: string;
    sources?: Array<{
      sourceName: string;
      unit?: string;
      decimalPlaces?: number;
      verticalDatum?: string;
    }>;
  };
  attribution?: Array<{ name?: string; url?: string }>;
}

export interface SupportedTopics {
  intersect: topicDefinitionOutside[];
  within: topicDefinitionOutside[];
  nearestNeighbour: topicDefinitionOutside[];
  valuesAtPoint: topicDefinitionOutside[];
}

export interface tempResult {
  result: GeoJSONFeatureCollectionDto;
  parameter: any;
  id: string;
  topic: string;
}

export type SpatialMetadata = Partial<{
  __geometryIdentifier__: string;
  __geoProperties: Record<string, unknown>;
  __requestParams: Record<string, unknown>;
  __topic: string;
  NO_RESULT: string;
  /** Optional value metadata exposed directly on feature properties */
  __unit?: string;
  __verticalDatum?: string;
  /** Optional attribution exposed directly on feature properties */
  __attribution?: Array<{ name?: string; url?: string }>;
}>;

export interface Source {
  /** The (possibly schema-qualified) name of the database relation. */
  source: string;
  /** A human-readable name to identify the source by. */
  name: string;
  /** The spatial reference system identifier used by this source. */
  srid: number;
  /** Optional per-source unit for value responses (e.g. "m") */
  unit?: string;
  /** Optional per-source decimal places for value rounding (e.g. "2") */
  decimalPlaces?: number;
  /** Optional per-source vertical datum (e.g. "DHHN2016") */
  verticalDatum?: string;
  /** Optional per-source attribution (replaces topic-level list for this source) */
  attribution?: Array<{ name?: string; url?: string }>;
}

export interface SqlLiteral {
  bindingName: string;
  value: string | number;
  sqlAlias: string;
}

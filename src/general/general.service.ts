import {
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { QueryFailedError, SelectQueryBuilder, DataSource } from 'typeorm';
import { TransformService } from '../transform/transform.service';
import { PostgresService } from './adapter/postgres.service';
import { DbAdapterService } from './db-adapter.service';
import { EsriJsonDto } from './dto/esri-json.dto';
import {
  GeoJSONFeatureCollectionDto,
  GeoJSONFeatureDto,
} from './dto/geo-json.dto';
import {
  ESRIJSON_PARAMETER,
  GEOJSON_PARAMETER,
  HTTP_STATUS_SQL_TIMEOUT,
  PG_CLIENT_READ_TIMEOUT_MESSAGE,
  STANDARD_CRS,
  SOURCE_NAME_PROPERTY,
  SQLSTATE_QUERY_CANCELED,
  STATS_KEY_ORDER,
  supportedDatabase,
  MAX_DECIMAL_PLACES,
} from './general.constants';
import {
  DBResponse,
  Source,
  SpatialMetadata,
  SupportedTopics,
  tempResult,
  topicDefinition,
  topicDefinitionOutside,
} from './general.interface';

@Injectable()
export class GeneralService implements OnModuleInit {
  private uniqueTopicsMap: Map<string, topicDefinitionOutside> = new Map();

  private topicGroupsToFilterFor?: string[];

  adapter: DbAdapterService = this.getDbAdapter();
  topicsArray: string[] = [];
  identifierSourceMap: Map<string, Source> = new Map<string, Source>();
  identifierAllowedAttributesMap: Map<string, string[]> = new Map<
    string,
    string[]
  >();
  identifierMultipleSourcesMap: Map<string, Source[]> = new Map<
    string,
    Source[]
  >();
  identifierValueMetadataMap: Map<
    string,
    {
      unit?: string;
      decimalPlaces?: number;
      verticalDatum?: string;
    }
  > = new Map();
  identifierAttributionMap: Map<
    string,
    Array<{ name?: string; url?: string }>
  > = new Map();
  methodeTopicSupport: SupportedTopics = {
    intersect: [],
    within: [],
    nearestNeighbour: [],
    valuesAtPoint: [],
  };

  constructor(
    private configService: ConfigService,
    private transformService: TransformService,
    private dataSource: DataSource,
  ) {
    /**
     * Explanation:
     * in the constructor we will set all dynamic settings from the env file.
     * This will be done once at the start of the service
     */
    this._initializeTopicGroupFilter(
      this.configService.get('GEOSPATIAL_ANALYZER_TOPIC_GROUP_FILTER'),
    );

    const configurationFromTopicJson: unknown =
      this.configService.get('__topicsConfig__');
    const check = this.checkTopicDefinition(configurationFromTopicJson);
    if (!check) {
      throw new InternalServerErrorException(
        `Topic.json is deprecated. Administration needs to update the definition.`,
      );
    }
    this._setDynamicTopicsConfigurations(configurationFromTopicJson);
  }

  /**
   * Runs once during application startup, after Nest has fully constructed
   * this provider, but before the app starts accepting requests. Determines
   * the actually installed PostGIS version and configures the adapter's
   * version-specific SQL generation accordingly (currently: whether
   * ST_Clip's `touched` parameter, added in PostGIS 3.5, may be used).
   *
   * This must live here rather than on PostgresService itself: Nest only
   * invokes lifecycle hooks (like OnModuleInit) on instances it manages via
   * its own DI container. PostgresService is created manually (`new
   * PostgresService()`) inside getDbAdapter(), so it never receives such a
   * hook. GeneralService, by contrast, is a regular DI-managed provider.
   */
  async onModuleInit(): Promise<void> {
    if (this.adapter instanceof PostgresService) {
      const result = await this.dataSource.query(
        'SELECT PostGIS_Lib_Version() AS version',
      );
      const version = result[0]?.version;

      if (!version) {
        throw new Error('Could not determine PostGIS version');
      }

      this.adapter.configureClipTouchedSupport(
        this.supportsClipTouched(version),
      );
    }
  }

  private supportsClipTouched(version: string): boolean {
    const match = version.match(/^(\d+)\.(\d+)/);

    if (!match) {
      throw new Error(`Invalid PostGIS version: ${version}`);
    }

    const major = Number(match[1]);
    const minor = Number(match[2]);

    return major > 3 || (major === 3 && minor >= 5);
  }

  private _initializeTopicGroupFilter(topicGroupFilterString: string) {
    topicGroupFilterString = topicGroupFilterString?.trim();
    if (!topicGroupFilterString) return;

    this.topicGroupsToFilterFor = topicGroupFilterString
      .split(',')
      .map((groupName) => groupName.trim());
  }

  /**
   * Returns a copy of the object with undefined/empty-string fields stripped,
   * or undefined if no fields remain. Used to omit optional metadata objects
   * entirely when none of their sub-fields are filled.
   */
  private _normalizeOptionalObject<T extends Record<string, unknown>>(
    obj: T | undefined | null,
  ): Partial<T> | undefined {
    if (!obj) return undefined;
    const result: Partial<T> = {};
    let hasValue = false;
    for (const [key, value] of Object.entries(obj)) {
      if (value !== undefined && value !== null && value !== '') {
        (result as Record<string, unknown>)[key] = value;
        hasValue = true;
      }
    }
    return hasValue ? result : undefined;
  }

  /**
   * Build a unified metadata section output for /topics responses.
   * Single-source topics merge topic-level + source-level into a flat object
   * (source overrides per field). Multi-source topics keep topic-level at the
   * top and add a sources[] array with one entry per source that carries its
   * own values.
   */
  private _buildOutputMetadataSection<T extends Record<string, unknown>>(
    t: topicDefinition,
    getTopicLevel: (topic: topicDefinition) => Partial<T> | undefined,
    getSourceLevel: (source: Source) => Partial<T> | undefined,
  ):
    | (Partial<T> & { sources?: Array<{ sourceName: string } & Partial<T>> })
    | undefined {
    const topicLevel = this._normalizeOptionalObject(getTopicLevel(t)) ?? {};

    if ('__source__' in t) {
      const sourceLevel =
        this._normalizeOptionalObject(getSourceLevel(t.__source__)) ?? {};
      const merged = { ...topicLevel, ...sourceLevel } as Partial<T>;
      return Object.keys(merged).length ? merged : undefined;
    }

    if ('__multipleSources__' in t) {
      const sourceEntries = t.__multipleSources__
        .map((s) => {
          const own = this._normalizeOptionalObject(getSourceLevel(s));
          if (!own) return undefined;
          return { sourceName: s.name, ...own } as {
            sourceName: string;
          } & Partial<T>;
        })
        .filter((e): e is { sourceName: string } & Partial<T> => Boolean(e));

      const out: Partial<T> & {
        sources?: Array<{ sourceName: string } & Partial<T>>;
      } = { ...topicLevel };
      if (sourceEntries.length) out.sources = sourceEntries;
      return Object.keys(out).length ? out : undefined;
    }

    return undefined;
  }

  /**
   * Collect the attribution list for a /topics response.
   * Produces a de-duplicated union of provider entries across all sources
   * (falling back to the topic-level list when a source has none).
   */
  private _collectAttribution(
    t: topicDefinition,
  ): Array<{ name?: string; url?: string }> | undefined {
    const topicLevel = t.__attribution__ ?? [];
    const sources: Source[] =
      '__source__' in t
        ? [t.__source__]
        : '__multipleSources__' in t
          ? t.__multipleSources__
          : [];

    const result: Array<{ name?: string; url?: string }> = [];
    const seen = new Set<string>();
    for (const s of sources) {
      const entries = s.attribution ?? topicLevel;
      for (const entry of entries) {
        const key = JSON.stringify(entry);
        if (!seen.has(key)) {
          seen.add(key);
          result.push(entry);
        }
      }
    }
    return result.length ? result : undefined;
  }

  private isObject(x: unknown): x is object {
    try {
      return '' in (x as object) || true;
    } catch (_e) {
      return false;
    }
  }

  private isValidDecimalPlaces(value: unknown): boolean {
    return (
      value === undefined ||
      (Number.isInteger(value) &&
        (value as number) >= 0 &&
        (value as number) <= MAX_DECIMAL_PLACES)
    );
  }

  private checkTopicDefinition(
    topicArray: unknown,
  ): topicArray is topicDefinition[] {
    return (
      Array.isArray(topicArray) &&
      topicArray.every((t: unknown): t is topicDefinition => {
        if (!this.isObject(t)) {
          return false;
        }

        // check mandatory values
        if (!Array.isArray((t as topicDefinition).identifiers)) {
          return false;
        }
        if (!(typeof (t as topicDefinition).title === 'string')) {
          return false;
        }

        const metadata = (t as topicDefinition).__valueMetadata__;

        if (metadata !== undefined) {
          if (
            typeof metadata !== 'object' ||
            metadata === null ||
            Array.isArray(metadata)
          ) {
            return false;
          }

          if (!this.isValidDecimalPlaces(metadata.decimalPlaces)) {
            return false;
          }
        }

        // check source object
        const checkSource = (s: unknown): s is Source => {
          return (
            typeof (s as Source).source == 'string' &&
            typeof (s as Source).name == 'string' &&
            typeof (s as Source).srid == 'number' &&
            this.isValidDecimalPlaces((s as Source).decimalPlaces)
          );
        };

        if ('__source__' in t) {
          return checkSource(
            (t as topicDefinition & { __source__: unknown }).__source__,
          );
        } else if ('__multipleSources__' in t) {
          const sources = (
            t as topicDefinition & { __multipleSources__: unknown }
          ).__multipleSources__;
          return (
            Array.isArray(sources) &&
            sources.every((s: unknown) => checkSource(s))
          );
        } else {
          return false;
        }
      })
    );
  }

  private _sortStatsKeys(
    stats: Record<string, unknown>,
  ): Record<string, unknown> {
    const orderedStats: Record<string, unknown> = {};

    for (const key of STATS_KEY_ORDER) {
      if (Object.prototype.hasOwnProperty.call(stats, key)) {
        orderedStats[key] = stats[key];
      }
    }

    // Preserve additional keys that are not part of the predefined order.
    for (const [key, value] of Object.entries(stats)) {
      if (!STATS_KEY_ORDER.includes(key)) {
        orderedStats[key] = value;
      }
    }

    return orderedStats;
  }

  getDbAdapter(): DbAdapterService {
    if (this.adapter) {
      return this.adapter;
    }
    const dbtype = process.env.GEOSPATIAL_ANALYZER_DB_TYPE;
    if (dbtype) {
      switch (dbtype) {
        case supportedDatabase.postgres: {
          /*
           * Version-specific configuration (e.g. ST_Clip's `touched`
           * parameter, PostGIS >= 3.5) is applied later, in onModuleInit(),
           * once the real PostGIS version has been determined. PostgresService
           * therefore needs no DataSource here.
           */
          return new PostgresService();
        }
        default: {
          throw new Error(`Unsupported database type: ${dbtype}`);
        }
      }
    }
    throw new Error('No database type configured');
  }

  getAllTopicsInformation(): topicDefinitionOutside[] {
    const allTopics = Array.from(this.uniqueTopicsMap.values());

    if (allTopics.length === 0) {
      throw new HttpException(
        'No topics found',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    return allTopics;
  }

  getTopicsInformationForOutsideSpecific(
    methode: keyof SupportedTopics,
  ): topicDefinitionOutside[] {
    const supportedTopics = this.methodeTopicSupport[methode];
    if (supportedTopics && supportedTopics.length) {
      return supportedTopics;
    }
    throw new HttpException(
      'Malformed topics configuration',
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
  }

  _setDynamicTopicsConfigurations(td: topicDefinition[]) {
    if (!td.length) {
      // error handling ?
      console.error('No topic definition set');
      return;
    }

    td.forEach((t) => {
      if (!this._doesTopicMatchGroupFilter(t)) return;

      const definition: topicDefinitionOutside = {
        identifiers: t.identifiers,
        title: t.title,
        description: t.description,
        supports: t.__supports__,
        attributes: t.__attributes__ ?? [],
      };

      const valueMetadata = this._buildOutputMetadataSection(
        t,
        (topic) => topic.__valueMetadata__,
        (source) => ({
          unit: source.unit,
          decimalPlaces: source.decimalPlaces,
          verticalDatum: source.verticalDatum,
        }),
      );
      if (valueMetadata) {
        definition.valueMetadata = valueMetadata;
      }

      const attribution = this._collectAttribution(t);
      if (attribution) {
        definition.attribution = attribution;
      }

      if (!this.uniqueTopicsMap.has(t.title)) {
        this.uniqueTopicsMap.set(t.title, definition);
      }

      Object.entries(this.methodeTopicSupport).forEach(([key, value]) => {
        if (!t.__supports__.length) {
          value.push(definition);
        } else if (t.__supports__.includes(key)) {
          value.push(definition);
        }
      });

      for (const identifier of t.identifiers) {
        this.topicsArray.push(identifier);

        if ('__source__' in t) {
          this.identifierSourceMap.set(identifier, t.__source__);
        }
        if ('__multipleSources__' in t) {
          this.identifierMultipleSourcesMap.set(
            identifier,
            t.__multipleSources__,
          );
        }

        // store per-topic value metadata (fallback) if present
        const topicValueMetadata = this._normalizeOptionalObject(
          (t as topicDefinition).__valueMetadata__,
        );
        if (topicValueMetadata) {
          this.identifierValueMetadataMap.set(identifier, topicValueMetadata);
        }

        // store per-topic attribution list (fallback) if present
        const topicAttribution = (t as topicDefinition).__attribution__;
        if (topicAttribution && topicAttribution.length) {
          this.identifierAttributionMap.set(identifier, topicAttribution);
        }

        if (t.__attributes__) {
          this.identifierAllowedAttributesMap.set(identifier, t.__attributes__);
        } else {
          this.identifierAllowedAttributesMap.set(identifier, ['*']);
        }
      }
    });
  }

  _doesTopicMatchGroupFilter(t: topicDefinition): boolean {
    if (!this.topicGroupsToFilterFor) return true;
    if (!t.__filterGroups__) return false;
    return (
      t.__filterGroups__.findIndex((groupDefinedOnTopic) =>
        this.topicGroupsToFilterFor.includes(groupDefinedOnTopic),
      ) != -1
    );
  }

  getTopics(): string[] {
    return this.topicsArray;
  }

  checkTopics(topics: string[]): boolean {
    return !!topics.every((val) => this.topicsArray.includes(val));
  }

  /**
   * Explanation:
   * Check if the dynamic service settings are set correctly
   * Improvement: Only once at the start and not on every start up
   */
  async dynamicValidation(topics: string[]): Promise<boolean> {
    if (this.checkTopics(topics)) {
      if (topics.every((t) => this.topicsArray.includes(t))) {
        return Promise.resolve(true);
      } else {
        throw new HttpException(
          'Malformed database configuration in topics',
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
    }

    if (this.getTopics()) {
      throw new HttpException(
        'Unsupported topic. Supported topics are: ' +
          this.getTopics().join(', '),
        HttpStatus.BAD_REQUEST,
      );
    }
    throw new HttpException(
      'Unsupported topics. No topics were found.',
      HttpStatus.BAD_REQUEST,
    );
  }

  /**
   * Explanation:
   * the database response has the attribute "response". Inside the response attribute is the defined geojson structure.
   */
  dbToGeoJSON(response: DBResponse[]): tempResult[] {
    const result = [] as tempResult[];
    if (response.length) {
      response.forEach((r) => {
        result.push({
          result: r.response,
          id: r.id,
          topic: r.topic,
          parameter: {},
        });
      });
      return result;
    } else {
      throw new HttpException(
        'Unexpected formate error',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Explanation:
   * Checks if the ID of the single geo feature if set and generates otherwise
   */
  getAndSetGeoID(geo: GeoJSONFeatureDto, index: number): string {
    if (geo.properties?.__geometryIdentifier__) {
      return geo.properties.__geometryIdentifier__;
    }

    if (!geo.properties) {
      geo.properties = {};
    }
    geo.properties.__geometryIdentifier__ = '__ID_' + index;

    return geo.properties.__geometryIdentifier__;
  }

  /**
   * Explanation:
   * Prepares response features by adding request parameters, geometry properties,
   * topic information, and optinal value metadata (unit and vertical datum) to each feature.
   * Handles cases where no results are found by creating a feature with NO_RESULT metadata.
   */
  prepareResponseFeatures(
    tmpResult: tempResult[],
    requestParams: Pick<
      GeospatialRequest,
      'outputFormat' | 'outSRS' | 'returnGeometry'
    >,
    map: Map<string, Record<string, unknown>>,
  ): void {
    if (!tmpResult?.length) {
      return;
    }
    tmpResult.forEach((result) => {
      const geo = result.result;
      const features = geo.features;
      if (!features?.length) {
        const props: SpatialMetadata = {
          NO_RESULT: 'No result to request',
          __topic: result.topic,
          __requestParams: requestParams,
          __geoProperties: map.get(result.id),
        };

        geo.features = [
          {
            type: 'Feature',
            properties: props,
            geometry: null,
          },
        ];
        return;
      } else {
        features.forEach((feature) => {
          if (feature.properties?.valueStats) {
            feature.properties.valueStats = this._sortStatsKeys(
              feature.properties.valueStats as Record<string, unknown>,
            );
          }
          feature.properties.__requestParams = requestParams;

          const isBufferFeature = feature.properties.__buffer === true;

          feature.properties.__geoProperties = map.get(result.id);

          if (isBufferFeature) {
            return;
          }

          feature.properties.__topic = result.topic;

          const sourceName = (feature.properties as any)[
            SOURCE_NAME_PROPERTY
          ] as string | undefined;

          const source = this._resolveSource(result.topic, sourceName);

          // merge per field: source override wins, topic-level is fallback
          const topicValueMetadata =
            this.identifierValueMetadataMap.get(result.topic) ?? {};

          const decimalPlaces = this.getDecimalPlaces(result.topic, source);

          if (decimalPlaces !== undefined) {
            (feature.properties as any).__decimalPlaces = decimalPlaces;
          }

          const unit = source?.unit ?? topicValueMetadata.unit;

          const verticalDatum =
            source?.verticalDatum ?? topicValueMetadata.verticalDatum;

          if (unit) {
            (feature.properties as any).__unit = unit;
          }

          if (verticalDatum) {
            (feature.properties as any).__verticalDatum = verticalDatum;
          }

          const topicAttribution = this.identifierAttributionMap.get(
            result.topic,
          );

          const providers = source?.attribution ?? topicAttribution;

          if (providers && providers.length) {
            (feature.properties as any).__attribution = providers;
          }
        });
      }
    });
  }

  /**
   * Number of decimal places for a value: a source value overrides the topic value.
   * 0 is a valid configuration, so only `undefined` falls back.
   */
  getDecimalPlaces(topic: string, source?: Source): number | undefined {
    return (
      source?.decimalPlaces ??
      this.identifierValueMetadataMap.get(topic)?.decimalPlaces
    );
  }

  getSourceForIdentifier(top: string): Source {
    return this.identifierSourceMap.get(top);
  }

  getMultipleDBNamesForIdentifier(top: string): Source[] {
    return this.identifierMultipleSourcesMap.get(top) ?? [];
  }

  private _resolveSource(
    topic: string,
    sourceName: string | undefined,
  ): Source | undefined {
    const multi = this.getMultipleDBNamesForIdentifier(topic);
    if (multi.length) {
      return sourceName ? multi.find((s) => s.name === sourceName) : undefined;
    }
    return this.getSourceForIdentifier(topic);
  }

  prepareDBResponse(
    query: any,
    requestParams: Pick<
      GeospatialRequest,
      'outputFormat' | 'outSRS' | 'returnGeometry'
    >,
    map: Map<string, Record<string, unknown>>,
  ): EsriJsonDto[] | GeoJSONFeatureDto[] {
    const result = this.dbToGeoJSON(query);
    this.prepareResponseFeatures(result, requestParams, map);

    const features = result.flatMap((r) => r.result.features);

    if (requestParams.outputFormat === ESRIJSON_PARAMETER) {
      return this.transformService.convertGeoJSONToEsriJSON({
        input: features,
        epsg: requestParams.outSRS || STANDARD_CRS,
      });
    }

    if (requestParams.outputFormat === GEOJSON_PARAMETER) {
      return this.transformService.transformIncorrectCRSGeoJsonArray(features);
    }

    return features;
  }

  /**
   * Explanation:
   * Function which prepares the user's input for the actual database query and which return the actual result
   * This function is used as the wrapper for all geometry-like interfaces
   */
  async calculateMethode(
    args: GeospatialRequest,
    qb: SelectQueryBuilder<GeospatialResultEntity>,
  ): Promise<GeoJSONFeatureDto[] | EsriJsonDto[]> {
    try {
      return await this.generelRoutine(args, qb);
    } catch (e: unknown) {
      // HttpExceptions are used for control flow, so we can simply forward them.
      if (e instanceof HttpException) {
        throw e;
      }

      if (e instanceof QueryFailedError && this.isTimeoutError(e)) {
        throw new HttpException(
          'The request cannot be processed in a timely manner',
          HTTP_STATUS_SQL_TIMEOUT,
        );
      }

      // Fallback: Any other error is unknown/unexpected, so a generic 500 must suffice.
      throw new HttpException(e, HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /**
   * Recognises a statement that was cancelled for running too long - by the
   * server, or by the driver's own read timeout. Both constants document why
   * they are matched the way they are.
   */
  private isTimeoutError(e: QueryFailedError): boolean {
    const sqlState = (e.driverError as { code?: string } | undefined)?.code;
    if (sqlState === SQLSTATE_QUERY_CANCELED) {
      return true;
    }

    return e.message === PG_CLIENT_READ_TIMEOUT_MESSAGE;
  }

  /**
   * Explanation:
   * Function which prepares the user's input for the actual database query and which return the actual result
   * This function is used as the wrapper for all geometry-like interfaces
   */
  async generelRoutine(
    args: GeospatialRequest,
    qb: SelectQueryBuilder<GeospatialResultEntity>,
  ): Promise<GeoJSONFeatureDto[] | EsriJsonDto[]> {
    await this.dynamicValidation(args.topics);

    const geoInput = this.transformService.normalizeInputGeometries(
      args.inputGeometries,
    );

    const dbResult = await qb.getRawMany<GeospatialResultEntity>();
    const requestParams = {
      outputFormat: args.outputFormat,
      outSRS: args.outSRS,
      returnGeometry: args.returnGeometry,
    };
    const idParameterMap = new Map(
      geoInput.map((geo, index) => [
        this.getAndSetGeoID(geo, index),
        geo.properties,
      ]),
    );

    const result = this.prepareDBResponse(
      dbResult,
      requestParams,
      idParameterMap,
    );
    if (!result.length) {
      throw new HttpException(
        'No result calculated!',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    return result;
  }
}

export interface GeospatialResultEntity {
  id: string;
  response: GeoJSONFeatureCollectionDto;
  topic: string;
}

/**
 * Represents one individual request out of the `m * n` logical requests represented by a `GeospatialRequest` with `m` features and `n` topics.
 */
export interface GeospatialLogicalRequest {
  feature: GeoJSONFeatureDto;
  featureIndex: number;
  fieldsToQuery: string[];
  topic: string;
  topicIndex: number;
  buffer?: number;
}

/**
 * Common parameters to the analytical endpoints.
 */
export interface GeospatialRequest {
  topics: string[];

  inputGeometries:
    | EsriJsonDto[]
    | GeoJSONFeatureDto[]
    | GeoJSONFeatureCollectionDto
    | GeoJSONFeatureCollectionDto[];

  outputFormat: string;

  outSRS: number;

  returnGeometry: boolean;

  /**
   * Optional buffer distance and its geometry around each input geometry in meters.
   */
  buffer?: number;
  returnBufferGeometry?: boolean;
}

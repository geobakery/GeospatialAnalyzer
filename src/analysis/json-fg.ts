import { BadRequestException } from '@nestjs/common';
import { InlineFeature, OUT_CRS } from './execute-request';

export const JSON_FG_CORE =
  'http://www.opengis.net/spec/json-fg-1/1.0/conf/core';

const CRS84_URIS = new Set([
  'http://www.opengis.net/def/crs/OGC/1.3/CRS84',
  'http://www.opengis.net/def/crs/OGC/0/CRS84h',
]);

export const LAT_LON_CRS_URIS = new Set([
  'http://www.opengis.net/def/crs/EPSG/0/4326',
  'http://www.opengis.net/def/crs/EPSG/0/4258',
]);

const CRS_URI_PATTERN =
  /^https?:\/\/www\.opengis\.net\/def\/crs\/(EPSG|OGC)\/[^/]+\/[^/]+$/;

export type InlineCollection = {
  type?: string;
  conformsTo?: unknown;
  coordRefSys?: unknown;
  features: InlineFeature[];
};

export type NormalizedInline = {
  features: InlineFeature[];
  srid: number;
  flipAxes: boolean;
};

type FgFeature = InlineFeature & { place?: unknown; coordRefSys?: unknown };

export function normalizeInlineCollection(
  value: InlineCollection,
  label: 'subject' | 'reference',
): NormalizedInline {
  const features = (value.features ?? []) as FgFeature[];
  const { conformsTo, coordRefSys } = value;

  const isJsonFg =
    conformsTo !== undefined ||
    coordRefSys !== undefined ||
    features.some((f) => f.place !== undefined);

  if (!isJsonFg) {
    return { features, srid: 4326, flipAxes: false };
  }

  const prefix = `${label}: JSON-FG input`;

  if (!Array.isArray(conformsTo) || !conformsTo.includes(JSON_FG_CORE)) {
    throw new BadRequestException(
      `${prefix} requires "conformsTo" containing "${JSON_FG_CORE}"`,
    );
  }

  if (typeof coordRefSys !== 'string' || !CRS_URI_PATTERN.test(coordRefSys)) {
    throw new BadRequestException(
      `${prefix} requires "coordRefSys" as a CRS URI, e.g. "http://www.opengis.net/def/crs/EPSG/0/25833"`,
    );
  }
  if (CRS84_URIS.has(coordRefSys)) {
    throw new BadRequestException(
      `${prefix}: "coordRefSys" must not be CRS84; use plain GeoJSON ("geometry" without "place") instead`,
    );
  }
  const srid = (OUT_CRS as Record<string, number | undefined>)[coordRefSys];
  if (srid === undefined) {
    throw new BadRequestException(
      `${prefix}: unsupported coordRefSys "${coordRefSys}"`,
    );
  }

  const normalized = features.map((feature, index) => {
    const name =
      feature.id !== undefined ? `'${String(feature.id)}'` : `#${index}`;

    if (
      feature.coordRefSys !== undefined &&
      feature.coordRefSys !== coordRefSys
    ) {
      throw new BadRequestException(
        `${prefix}: feature ${name} has a differing "coordRefSys"; only one CRS per collection is supported`,
      );
    }

    const place = feature.place as
      { type?: unknown; coordinates?: unknown } | null | undefined;
    if (
      place == null ||
      typeof place !== 'object' ||
      typeof place.type !== 'string' ||
      !Array.isArray(place.coordinates)
    ) {
      throw new BadRequestException(
        `${prefix}: feature ${name} requires a "place" geometry with "type" and "coordinates"`,
      );
    }

    const rest: Record<string, unknown> = { ...feature };
    delete rest.place;
    delete rest.coordRefSys;
    return { ...rest, geometry: place } as unknown as InlineFeature;
  });

  return {
    features: normalized,
    srid,
    flipAxes: LAT_LON_CRS_URIS.has(coordRefSys),
  };
}

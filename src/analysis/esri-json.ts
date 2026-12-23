import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { EsriJsonDto } from '../general/dto/esri-json.dto';
import { InlineFeature, EsriCollection } from './execute-request';
import { NormalizedInline } from './json-fg';
import { TransformService } from '../transform/transform.service';

const ID_ATTRIBUTES = ['id', 'objectid'];

export function normalizeEsriCollection(
  value: EsriCollection,
  label: 'subject' | 'reference',
  transformService: TransformService,
): NormalizedInline {
  const prefix = `${label}: EsriJSON input`;

  const plain = value.features.map((feature, index) => {
    const geometry = feature.geometry as
      | (Record<string, unknown> & {
          spatialReference?: { wkid?: number; latestWkid?: number };
        })
      | null
      | undefined;
    if (!geometry) {
      throw new BadRequestException(
        `${prefix}: feature #${index} requires a geometry`,
      );
    }

    const sr = geometry.spatialReference ?? value.spatialReference;
    const wkid = sr?.latestWkid ?? sr?.wkid;
    if (wkid === undefined) {
      throw new BadRequestException(
        `${prefix}: feature #${index} requires a spatialReference (geometry or collection)`,
      );
    }
    return {
      ...feature,
      geometry: { ...geometry, spatialReference: { wkid } },
    };
  });

  const geoJson = transformService.convertEsriJSONToGeoJSON({
    input: plainToInstance(EsriJsonDto, plain),
  });

  const features = geoJson.map((feature, index) => {
    const attributes = value.features[index].attributes ?? {};
    const idEntry = Object.entries(attributes).find(([key]) =>
      ID_ATTRIBUTES.includes(key.toLowerCase()),
    );
    return {
      ...feature,
      ...(idEntry && idEntry[1] != null ? { id: String(idEntry[1]) } : {}),
    } as unknown as InlineFeature;
  });

  return { features, srid: 4326, flipAxes: false };
}

import { Body, Controller, HttpCode, Param, Post, Res } from '@nestjs/common';
import { ApiBody, ApiExtraModels, ApiTags } from '@nestjs/swagger';
import {
  GeoJSONLineString,
  GeoJSONPoint,
  GeoJSONPolygon,
} from '../general/dto/geo-geometry.dto';
import { AnalysisService } from './analysis.service';
import { executeRequestSchema, GEO_JSON_MEDIA_TYPE } from './execute-request';
import type { ExecuteRequest } from './execute-request';

@ApiTags('Analysis')
@Controller({ version: '3', path: 'analysis/processes' })
@ApiExtraModels(GeoJSONPoint, GeoJSONLineString, GeoJSONPolygon)
export class AnalysisController {
  constructor(private readonly analysisService: AnalysisService) {}

  @ApiBody({ schema: executeRequestSchema() })
  @HttpCode(200)
  @Post(':processId/execution')
  async execute(
    @Param('processId') processId: string,
    @Body() body: ExecuteRequest,
    @Res({ passthrough: true })
    reply: { header(name: string, value: string): unknown },
  ) {
    const result = await this.analysisService.execute(processId, body);
    reply.header(
      'Content-Type',
      body.outputs?.result?.format?.mediaType ?? GEO_JSON_MEDIA_TYPE,
    );
    return result;
  }
}

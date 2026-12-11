import { Body, Controller, Header, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBody, ApiExtraModels, ApiTags } from '@nestjs/swagger';
import {
  GeoJSONLineString,
  GeoJSONPoint,
  GeoJSONPolygon,
} from '../general/dto/geo-geometry.dto';
import { AnalysisService } from './analysis.service';
import { executeRequestSchema } from './execute-request';
import type { ExecuteRequest } from './execute-request';

@ApiTags('Analysis')
@Controller({ version: '3', path: 'analysis/processes' })
@ApiExtraModels(GeoJSONPoint, GeoJSONLineString, GeoJSONPolygon)
export class AnalysisController {
  constructor(private readonly analysisService: AnalysisService) {}

  @ApiBody({ schema: executeRequestSchema() })
  @HttpCode(200)
  @Header('Content-Type', 'application/geo+json')
  @Post(':processId/execution')
  execute(
    @Param('processId') processId: string,
    @Body() body: ExecuteRequest,
  ) {
    return this.analysisService.execute(processId, body);
  }
}
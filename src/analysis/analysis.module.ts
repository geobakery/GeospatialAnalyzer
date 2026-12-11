import { Module } from '@nestjs/common';
import { GeneralModule } from '../general/general.module';
import { AnalysisController } from './analysis.controller';
import { AnalysisService } from './analysis.service';

@Module({
  imports: [GeneralModule],
  controllers: [AnalysisController],
  providers: [AnalysisService],
})
export class AnalysisModule {}
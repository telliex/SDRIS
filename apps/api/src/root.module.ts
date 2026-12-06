import { Module } from '@nestjs/common';
import { AppModule } from './app.module';
import { EvidenceModule } from './evidence/evidence.module';

/** The runnable application: the health module plus the Evidence import API (local/test environments only). */
@Module({ imports: [AppModule, EvidenceModule.register()] })
export class RootModule {}

import { Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { EVIDENCE_IMPORTS, EvidenceController } from './evidence.controller';
import { composeEvidence, type ComposedEvidence } from './evidence.composition';

const COMPOSED = Symbol('EVIDENCE_COMPOSED');

@Module({})
export class EvidenceModule implements OnApplicationShutdown {
  constructor(private readonly composed: ComposedEvidence) {}

  /** `composed` is injectable for tests; production composes from the environment. */
  static register(composed?: ComposedEvidence): DynamicModule {
    return {
      module: EvidenceModule,
      controllers: [EvidenceController],
      providers: [
        { provide: COMPOSED, useFactory: () => composed ?? composeEvidence() },
        {
          provide: EVIDENCE_IMPORTS,
          useFactory: (c: ComposedEvidence) => c.imports,
          inject: [COMPOSED],
        },
        {
          provide: EvidenceModule,
          useFactory: (c: ComposedEvidence) => new EvidenceModule(c),
          inject: [COMPOSED],
        },
      ],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.composed.close();
  }
}

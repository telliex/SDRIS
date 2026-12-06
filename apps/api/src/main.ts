import 'reflect-metadata';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { loadLocalEnvFile } from '@sdris/database';
import { resolveApiHost } from './evidence/loopback';
import { RootModule } from './root.module';

async function bootstrap(): Promise<void> {
  // Local configuration (`.env.local`, never committed) is loaded before the Evidence module is composed, except in
  // production mode, where no local file is ever read. Variables already set in the environment win.
  if (process.env.NODE_ENV?.trim().toLowerCase() !== 'production') {
    loadLocalEnvFile(path.resolve(__dirname, '..', '..', '..'));
  }
  // Refuse to start on a non-loopback bind before anything is composed: the MVP API has no authentication.
  const host = resolveApiHost(process.env);
  const app = await NestFactory.create(RootModule);
  app.enableShutdownHooks();
  await app.listen(Number(process.env.API_PORT ?? 4000), host);
}
void bootstrap();

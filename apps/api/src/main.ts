import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { RootModule } from './root.module';
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(RootModule);
  app.enableShutdownHooks();
  await app.listen(Number(process.env.API_PORT ?? 4000), '0.0.0.0');
}
void bootstrap();

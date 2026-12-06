import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  UploadedFile,
  UploadedFiles,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AnyFilesInterceptor, FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { DEFAULT_IMPORT_LIMITS, type ImportService } from '@sdris/evidence/composition';
import type {
  FindingDraftDto,
  ImportBatchDto,
  ImportBatchSummaryDto,
  FindingStatusDto,
} from '@sdris/evidence';
import { ContentLengthGuard } from './content-length.guard';
import { LoopbackGuard } from './loopback';
import { EvidenceExceptionFilter } from './evidence.filter';

export const EVIDENCE_IMPORTS = Symbol('EVIDENCE_IMPORTS');

const L = DEFAULT_IMPORT_LIMITS;
/** Multipart text fields (label, serial, part, text). `fieldSize` bounds the pasted text. */
const TEXT_LIMITS = {
  files: 1,
  fileSize: L.maxPasteBytes + 1024,
  fields: 8,
  fieldSize: L.maxPasteBytes + 1024,
  parts: 9,
};
const FILES_LIMITS = {
  files: L.maxFiles,
  fileSize: L.maxFileBytes,
  fields: 8,
  fieldSize: 1024,
  parts: L.maxFiles + 8,
};
const ZIP_LIMITS = {
  files: 1,
  fileSize: L.zip.maxArchiveBytes,
  fields: 8,
  fieldSize: 1024,
  parts: 9,
};

interface UploadedMemoryFile {
  readonly originalname: string;
  readonly buffer: Buffer;
}

/** Multer decodes file names as latin1; browsers send UTF-8. */
const fileName = (file: UploadedMemoryFile): string =>
  Buffer.from(file.originalname, 'latin1').toString('utf8');

interface MetaBody {
  readonly label?: unknown;
  readonly serialNumber?: unknown;
  readonly partNumber?: unknown;
  readonly text?: unknown;
}

const optional = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;
const meta = (body: MetaBody | undefined) => ({
  label: optional(body?.label),
  serialNumber: optional(body?.serialNumber),
  partNumber: optional(body?.partNumber),
});

/**
 * HTTP surface of the Evidence import (MVP v1). The controller validates transport concerns (size, shape) and calls the
 * Evidence service; it never touches the database. Findings are never accepted implicitly: every finding starts as DRAFT.
 */
@Controller()
@UseFilters(EvidenceExceptionFilter)
@UseGuards(LoopbackGuard, ContentLengthGuard)
export class EvidenceController {
  constructor(@Inject(EVIDENCE_IMPORTS) private readonly imports: ImportService) {}

  @Post('imports/text')
  @UseInterceptors(AnyFilesInterceptor({ limits: TEXT_LIMITS }))
  importText(
    @UploadedFiles() files: (UploadedMemoryFile & { readonly fieldname?: string })[] | undefined,
    @Body() body: MetaBody | undefined,
  ): Promise<ImportBatchDto> {
    // The exact bytes arrive as a file part named `text` (browsers normalise line breaks inside plain form fields to CRLF).
    // A plain `text` field is accepted too, for simple clients.
    const part = files?.find((f) => f.fieldname === 'text');
    const text = part !== undefined ? part.buffer.toString('utf8') : (optional(body?.text) ?? '');
    return this.imports.importText({ ...meta(body), text });
  }

  @Post('imports/files')
  @UseInterceptors(FilesInterceptor('files', L.maxFiles, { limits: FILES_LIMITS }))
  importFiles(
    @UploadedFiles() files: UploadedMemoryFile[] | undefined,
    @Body() body: MetaBody | undefined,
  ): Promise<ImportBatchDto> {
    return this.imports.importFiles({
      ...meta(body),
      files: (files ?? []).map((f) => ({ name: fileName(f), content: f.buffer })),
    });
  }

  @Post('imports/zip')
  @UseInterceptors(FileInterceptor('archive', { limits: ZIP_LIMITS }))
  importZip(
    @UploadedFile() archive: UploadedMemoryFile | undefined,
    @Body() body: MetaBody | undefined,
  ): Promise<ImportBatchDto> {
    if (archive === undefined) throw new BadRequestException();
    return this.imports.importZip({
      ...meta(body),
      name: fileName(archive),
      content: archive.buffer,
    });
  }

  @Get('imports')
  list(@Query('limit') limit?: string): Promise<readonly ImportBatchSummaryDto[]> {
    return this.imports.listBatches(
      limit === undefined ? undefined : Number.parseInt(limit, 10) || undefined,
    );
  }

  @Get('imports/:id')
  async get(@Param('id') id: string): Promise<ImportBatchDto> {
    const batch = await this.imports.getBatch(id);
    if (batch === null) throw new NotFoundException();
    return batch;
  }

  @Post('imports/:id/case')
  @HttpCode(200)
  async linkCase(
    @Param('id') id: string,
    @Body() body: { readonly caseId?: unknown } | undefined,
  ): Promise<ImportBatchDto> {
    const batch = await this.imports.linkBatchToCase(
      id,
      typeof body?.caseId === 'string' ? body.caseId.trim() : '',
    );
    if (batch === null) throw new NotFoundException();
    return batch;
  }

  @Get('cases/:caseId/imports')
  byCase(@Param('caseId') caseId: string): Promise<readonly ImportBatchSummaryDto[]> {
    return this.imports.listBatchesByCase(caseId);
  }

  @Get('findings/:id')
  async finding(@Param('id') id: string): Promise<FindingDraftDto> {
    const finding = await this.imports.getFinding(id);
    if (finding === null) throw new NotFoundException();
    return finding;
  }

  /** The only way a finding leaves DRAFT: an explicit decision. */
  @Post('findings/:id/decision')
  @HttpCode(200)
  async decide(
    @Param('id') id: string,
    @Body() body: { readonly decision?: unknown } | undefined,
  ): Promise<FindingDraftDto> {
    const decision = body?.decision;
    if (decision !== 'ACCEPTED' && decision !== 'REJECTED') throw new BadRequestException();
    const updated = await this.imports.decideFinding(
      id,
      decision as Exclude<FindingStatusDto, 'DRAFT'>,
    );
    if (updated === null) throw new NotFoundException();
    return updated;
  }
}

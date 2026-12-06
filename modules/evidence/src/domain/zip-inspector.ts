import { crc32, inflateRawSync } from 'node:zlib';
import { ImportRejectedError, type ImportLimits, type RejectedEntry } from './import-errors';
import { isSupportedLogName } from './source-names';

/**
 * Safe, dependency-free ZIP reading for one server log collection.
 *
 * The archive is inspected from its central directory BEFORE any entry is inflated, and the whole archive is refused
 * (nothing is extracted) when it holds a path-traversal name, a symbolic link, an encrypted entry, ZIP64 or an unknown
 * compression method, a duplicate name, too many entries, an oversized entry, or declares too much expanded data. Each
 * entry is then inflated with a hard output ceiling equal to its declared size, so a header that understates the real
 * size cannot expand past it, and its CRC-32 and length must match. Only supported text-log names are returned;
 * other regular entries are recorded as rejected and the rest of the batch goes ahead.
 */

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;
const MAX_NAME_BYTES = 512;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

export interface ZipLogEntry {
  /** The entry path inside the archive, exactly as stored (validated: relative, no `..`). */
  readonly path: string;
  readonly content: Buffer;
}

export interface ZipInspection {
  readonly entries: readonly ZipLogEntry[];
  readonly rejected: readonly RejectedEntry[];
}

interface CentralEntry {
  readonly name: string;
  readonly flags: number;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localOffset: number;
  readonly isDirectory: boolean;
}

const bad = (message: string): ImportRejectedError =>
  new ImportRejectedError('ZIP_INVALID', message);

function findEndOfCentralDirectory(zip: Buffer): number {
  const lowest = Math.max(0, zip.length - EOCD_MIN - MAX_COMMENT);
  for (let offset = zip.length - EOCD_MIN; offset >= lowest; offset -= 1) {
    if (zip.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
  }
  throw bad('The file is not a ZIP archive (no end-of-central-directory record).');
}

/** Rejects names that could escape an extraction directory or are not plain relative paths. */
function assertSafeName(name: string): void {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw new ImportRejectedError(
      'ZIP_PATH_TRAVERSAL',
      'An archive entry name contains control characters.',
    );
  }
  if (
    name.startsWith('/') ||
    name.startsWith('\\') ||
    /^[A-Za-z]:/.test(name) ||
    name.includes('\\')
  ) {
    throw new ImportRejectedError(
      'ZIP_PATH_TRAVERSAL',
      `An archive entry has an absolute or backslash path: ${JSON.stringify(name.slice(0, 80))}.`,
    );
  }
  const parts = name.split('/');
  if (parts.some((part) => part === '..')) {
    throw new ImportRejectedError(
      'ZIP_PATH_TRAVERSAL',
      `An archive entry escapes the archive root: ${JSON.stringify(name.slice(0, 80))}.`,
    );
  }
}

function readCentralDirectory(zip: Buffer, limits: ImportLimits['zip']): CentralEntry[] {
  const eocd = findEndOfCentralDirectory(zip);
  const disk = zip.readUInt16LE(eocd + 4);
  const cdDisk = zip.readUInt16LE(eocd + 6);
  const total = zip.readUInt16LE(eocd + 10);
  const cdSize = zip.readUInt32LE(eocd + 12);
  const cdOffset = zip.readUInt32LE(eocd + 16);
  if (disk !== 0 || cdDisk !== 0) throw bad('Multi-disk archives are not supported.');
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ImportRejectedError('ZIP_UNSUPPORTED_FEATURE', 'ZIP64 archives are not supported.');
  }
  if (total > limits.maxEntries) {
    throw new ImportRejectedError(
      'ZIP_TOO_MANY_ENTRIES',
      `The archive has ${total} entries; the limit is ${limits.maxEntries}.`,
    );
  }
  if (cdOffset + cdSize > eocd) throw bad('The central directory lies outside the archive.');

  const entries: CentralEntry[] = [];
  let offset = cdOffset;
  for (let index = 0; index < total; index += 1) {
    if (offset + 46 > zip.length || zip.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw bad('The central directory is damaged.');
    }
    const versionMadeBy = zip.readUInt16LE(offset + 4);
    const flags = zip.readUInt16LE(offset + 8);
    const method = zip.readUInt16LE(offset + 10);
    const crc = zip.readUInt32LE(offset + 16);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const uncompressedSize = zip.readUInt32LE(offset + 24);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const externalAttributes = zip.readUInt32LE(offset + 38);
    const localOffset = zip.readUInt32LE(offset + 42);
    if (nameLength === 0 || nameLength > MAX_NAME_BYTES)
      throw bad('An entry name has an invalid length.');
    const next = offset + 46 + nameLength + extraLength + commentLength;
    if (next > cdOffset + cdSize || next > zip.length)
      throw bad('The central directory is damaged.');
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localOffset === 0xffffffff
    ) {
      throw new ImportRejectedError('ZIP_UNSUPPORTED_FEATURE', 'ZIP64 entries are not supported.');
    }
    const name = zip.toString('utf8', offset + 46, offset + 46 + nameLength);
    assertSafeName(name);
    if ((flags & 0x1) !== 0 || (flags & 0x40) !== 0) {
      throw new ImportRejectedError(
        'ZIP_ENCRYPTED',
        `Entry ${JSON.stringify(name.slice(0, 80))} is encrypted.`,
      );
    }
    // Unix mode lives in the high 16 bits when the entry was made on a Unix-like host (version-made-by high byte 3).
    const unixMode = versionMadeBy >> 8 === 3 ? externalAttributes >>> 16 : 0;
    if ((unixMode & 0xf000) === 0xa000) {
      throw new ImportRejectedError(
        'ZIP_SYMLINK',
        `Entry ${JSON.stringify(name.slice(0, 80))} is a symbolic link.`,
      );
    }
    if (
      (unixMode & 0xf000) !== 0 &&
      (unixMode & 0xf000) !== 0x8000 &&
      (unixMode & 0xf000) !== 0x4000
    ) {
      throw new ImportRejectedError(
        'ZIP_UNSUPPORTED_FEATURE',
        `Entry ${JSON.stringify(name.slice(0, 80))} is a special file (device, socket or pipe).`,
      );
    }
    if (method !== METHOD_STORED && method !== METHOD_DEFLATE) {
      throw new ImportRejectedError(
        'ZIP_UNSUPPORTED_FEATURE',
        `Entry ${JSON.stringify(name.slice(0, 80))} uses compression method ${method}; only stored and deflate are supported.`,
      );
    }
    entries.push({
      name,
      flags,
      method,
      crc,
      compressedSize,
      uncompressedSize,
      localOffset,
      isDirectory: name.endsWith('/') || (unixMode & 0xf000) === 0x4000,
    });
    offset = next;
  }
  return entries;
}

function entryData(zip: Buffer, entry: CentralEntry): Buffer {
  const at = entry.localOffset;
  if (at + 30 > zip.length || zip.readUInt32LE(at) !== LOCAL_SIGNATURE) {
    throw new ImportRejectedError(
      'ZIP_CORRUPT_ENTRY',
      `Entry ${JSON.stringify(entry.name.slice(0, 80))} has a damaged local header.`,
    );
  }
  const start = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
  const end = start + entry.compressedSize;
  if (end > zip.length) {
    throw new ImportRejectedError(
      'ZIP_CORRUPT_ENTRY',
      `Entry ${JSON.stringify(entry.name.slice(0, 80))} runs past the end of the archive.`,
    );
  }
  return zip.subarray(start, end);
}

function inflateEntry(zip: Buffer, entry: CentralEntry): Buffer {
  const raw = entryData(zip, entry);
  let output: Buffer;
  if (entry.method === METHOD_STORED) {
    output = Buffer.from(raw);
  } else {
    try {
      // maxOutputLength is the declared size: a lying header cannot make the inflater produce more.
      output = inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.uncompressedSize) });
    } catch (error) {
      const code = (error as { code?: string }).code;
      throw new ImportRejectedError(
        code === 'ERR_BUFFER_TOO_LARGE' ? 'ZIP_EXPANSION_LIMIT' : 'ZIP_CORRUPT_ENTRY',
        code === 'ERR_BUFFER_TOO_LARGE'
          ? `Entry ${JSON.stringify(entry.name.slice(0, 80))} expands beyond its declared size.`
          : `Entry ${JSON.stringify(entry.name.slice(0, 80))} cannot be decompressed.`,
      );
    }
  }
  if (output.length !== entry.uncompressedSize || crc32(output) !== entry.crc) {
    throw new ImportRejectedError(
      'ZIP_CORRUPT_ENTRY',
      `Entry ${JSON.stringify(entry.name.slice(0, 80))} does not match its declared size or checksum.`,
    );
  }
  return output;
}

export function inspectZip(archive: Buffer, limits: ImportLimits): ZipInspection {
  if (archive.length > limits.zip.maxArchiveBytes) {
    throw new ImportRejectedError(
      'ZIP_TOO_LARGE',
      `The archive is ${archive.length} bytes; the limit is ${limits.zip.maxArchiveBytes}.`,
    );
  }
  if (archive.length < EOCD_MIN) throw bad('The file is not a ZIP archive.');
  const central = readCentralDirectory(archive, limits.zip);

  const seen = new Set<string>();
  let declaredTotal = 0;
  for (const entry of central) {
    const key = entry.name.toLowerCase();
    if (seen.has(key)) {
      throw new ImportRejectedError(
        'ZIP_DUPLICATE_ENTRY',
        `The archive lists ${JSON.stringify(entry.name.slice(0, 80))} more than once.`,
      );
    }
    seen.add(key);
    if (entry.isDirectory) continue;
    if (entry.uncompressedSize > limits.zip.maxEntryBytes) {
      throw new ImportRejectedError(
        'ZIP_ENTRY_TOO_LARGE',
        `Entry ${JSON.stringify(entry.name.slice(0, 80))} declares ${entry.uncompressedSize} bytes; the limit is ${limits.zip.maxEntryBytes}.`,
      );
    }
    if (
      entry.method === METHOD_DEFLATE &&
      entry.compressedSize > 0 &&
      entry.uncompressedSize / entry.compressedSize > limits.zip.maxRatio
    ) {
      throw new ImportRejectedError(
        'ZIP_EXPANSION_LIMIT',
        `Entry ${JSON.stringify(entry.name.slice(0, 80))} has an expansion ratio above ${limits.zip.maxRatio}.`,
      );
    }
    declaredTotal += entry.uncompressedSize;
    if (declaredTotal > limits.zip.maxExpandedBytes) {
      throw new ImportRejectedError(
        'ZIP_EXPANSION_LIMIT',
        `The archive would expand beyond ${limits.zip.maxExpandedBytes} bytes.`,
      );
    }
  }

  const entries: ZipLogEntry[] = [];
  const rejected: RejectedEntry[] = [];
  for (const entry of central) {
    if (entry.isDirectory) continue;
    const base = entry.name.slice(entry.name.lastIndexOf('/') + 1);
    if (base.startsWith('.') || entry.name.startsWith('__MACOSX/')) {
      rejected.push({
        name: entry.name,
        reason: 'UNSUPPORTED_FILE_TYPE',
        detail: 'Hidden or archive-metadata file.',
      });
      continue;
    }
    if (!isSupportedLogName(base)) {
      rejected.push({
        name: entry.name,
        reason: 'UNSUPPORTED_FILE_TYPE',
        detail: 'Not a supported text-log file name.',
      });
      continue;
    }
    if (entry.uncompressedSize === 0) {
      rejected.push({ name: entry.name, reason: 'EMPTY_FILE', detail: 'The entry is empty.' });
      continue;
    }
    entries.push({ path: entry.name, content: inflateEntry(archive, entry) });
  }
  if (entries.length === 0) {
    throw new ImportRejectedError(
      'NO_SUPPORTED_FILES',
      'The archive contains no supported text-log files.',
    );
  }
  return { entries, rejected };
}

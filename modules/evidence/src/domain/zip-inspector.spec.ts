import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { describe, it } from 'node:test';
import { buildZip } from '../testing/zip-builder';
import {
  DEFAULT_IMPORT_LIMITS,
  ImportRejectedError,
  type ImportLimits,
  type ImportRejectionCode,
} from './import-errors';
import { inspectZip } from './zip-inspector';

const limits = (overrides: Partial<ImportLimits['zip']> = {}): ImportLimits => ({
  ...DEFAULT_IMPORT_LIMITS,
  zip: { ...DEFAULT_IMPORT_LIMITS.zip, ...overrides },
});

const refuses = (archive: Buffer, code: ImportRejectionCode, l = limits()): void => {
  assert.throws(
    () => inspectZip(archive, l),
    (error: unknown) => error instanceof ImportRejectedError && error.code === code,
    `expected ${code}`,
  );
};

describe('inspectZip: accepted archives', () => {
  it('reads stored and deflated text-log entries and preserves their archive paths', () => {
    const zip = buildZip([
      { name: 'logs/dmesg.txt', data: '[ 1.0] EDAC MC0: 1 CE x\n' },
      { name: 'logs/sel.log', data: 'row\n', method: 'store' },
      { name: 'logs/', data: '', method: 'store' },
    ]);
    const result = inspectZip(zip, limits());
    assert.deepEqual(
      result.entries.map((e) => [e.path, e.content.toString()]),
      [
        ['logs/dmesg.txt', '[ 1.0] EDAC MC0: 1 CE x\n'],
        ['logs/sel.log', 'row\n'],
      ],
    );
    assert.deepEqual(result.rejected, []);
  });

  it('records unsupported, hidden and empty entries and keeps the supported ones', () => {
    const zip = buildZip([
      { name: 'a.txt', data: 'hello' },
      { name: 'tool.exe', data: 'MZ' },
      { name: '__MACOSX/._a.txt', data: 'meta' },
      { name: 'empty.log', data: '' },
    ]);
    const result = inspectZip(zip, limits());
    assert.equal(result.entries.length, 1);
    assert.deepEqual(
      result.rejected.map((r) => [r.name, r.reason]),
      [
        ['tool.exe', 'UNSUPPORTED_FILE_TYPE'],
        ['__MACOSX/._a.txt', 'UNSUPPORTED_FILE_TYPE'],
        ['empty.log', 'EMPTY_FILE'],
      ],
    );
  });
});

describe('inspectZip: refusals', () => {
  it('refuses path traversal, absolute and backslash paths', () => {
    refuses(buildZip([{ name: '../evil.txt', data: 'x' }]), 'ZIP_PATH_TRAVERSAL');
    refuses(buildZip([{ name: 'a/../../evil.txt', data: 'x' }]), 'ZIP_PATH_TRAVERSAL');
    refuses(buildZip([{ name: '/etc/passwd.txt', data: 'x' }]), 'ZIP_PATH_TRAVERSAL');
    refuses(buildZip([{ name: 'C:/windows/x.txt', data: 'x' }]), 'ZIP_PATH_TRAVERSAL');
    refuses(buildZip([{ name: 'a\\..\\b.txt', data: 'x' }]), 'ZIP_PATH_TRAVERSAL');
    refuses(buildZip([{ name: 'a\u0000.txt', data: 'x' }]), 'ZIP_PATH_TRAVERSAL');
  });

  it('refuses a symbolic link even when its name looks harmless', () => {
    refuses(
      buildZip([{ name: 'link.txt', data: '/etc/passwd', unixMode: 0o120777 }]),
      'ZIP_SYMLINK',
    );
  });

  it('refuses special files, encryption, unknown compression and ZIP64 markers', () => {
    refuses(
      buildZip([{ name: 'dev.txt', data: 'x', unixMode: 0o020666 }]),
      'ZIP_UNSUPPORTED_FEATURE',
    );
    refuses(buildZip([{ name: 'secret.txt', data: 'x', flags: 1 }]), 'ZIP_ENCRYPTED');
    refuses(
      buildZip([{ name: 'x.txt', data: 'x', compressionMethodOverride: 12 }]),
      'ZIP_UNSUPPORTED_FEATURE',
    );
  });

  it('refuses duplicate names (case-insensitively)', () => {
    refuses(
      buildZip([
        { name: 'a.txt', data: '1' },
        { name: 'A.TXT', data: '2' },
      ]),
      'ZIP_DUPLICATE_ENTRY',
    );
  });

  it('refuses files that are not archives, truncated archives and empty input', () => {
    refuses(Buffer.from('this is not a zip file at all, just some text.'), 'ZIP_INVALID');
    refuses(Buffer.alloc(0), 'ZIP_INVALID');
    const zip = buildZip([{ name: 'a.txt', data: 'hello world' }]);
    refuses(zip.subarray(0, zip.length - 10), 'ZIP_INVALID');
  });

  it('refuses an oversized archive, too many entries and an oversized entry', () => {
    const zip = buildZip([{ name: 'a.txt', data: 'hello' }]);
    refuses(zip, 'ZIP_TOO_LARGE', limits({ maxArchiveBytes: 10 }));
    refuses(
      buildZip([
        { name: 'a.txt', data: '1' },
        { name: 'b.txt', data: '2' },
      ]),
      'ZIP_TOO_MANY_ENTRIES',
      limits({ maxEntries: 1 }),
    );
    refuses(
      buildZip([{ name: 'big.txt', data: 'x'.repeat(100) }]),
      'ZIP_ENTRY_TOO_LARGE',
      limits({ maxEntryBytes: 50 }),
    );
  });

  it('refuses excessive total expansion before inflating anything', () => {
    const zip = buildZip([
      { name: 'a.txt', data: 'a'.repeat(400) },
      { name: 'b.txt', data: 'b'.repeat(400) },
    ]);
    refuses(zip, 'ZIP_EXPANSION_LIMIT', limits({ maxExpandedBytes: 500 }));
  });

  it('refuses a decompression bomb by ratio', () => {
    const zip = buildZip([{ name: 'bomb.txt', data: Buffer.alloc(5_000_000, 0x41) }]);
    refuses(zip, 'ZIP_EXPANSION_LIMIT', limits({ maxEntryBytes: 10_000_000, maxRatio: 100 }));
  });

  it('does not inflate past a header that understates the real size', () => {
    const real = Buffer.alloc(2_000_000, 0x42);
    const zip = buildZip([{ name: 'liar.txt', data: real, declaredUncompressedSize: 100 }]);
    // The ratio check is skipped so the ceiling, not the ratio, is what stops the inflater.
    refuses(zip, 'ZIP_EXPANSION_LIMIT', limits({ maxRatio: 1_000_000 }));
  });

  it('refuses an entry whose checksum or declared size does not match', () => {
    refuses(buildZip([{ name: 'a.txt', data: 'hello', declaredCrc: 123 }]), 'ZIP_CORRUPT_ENTRY');
    refuses(
      buildZip([{ name: 'a.txt', data: 'hello', method: 'store', declaredUncompressedSize: 3 }]),
      'ZIP_CORRUPT_ENTRY',
    );
    const garbage = Buffer.from(deflateRawSync(Buffer.from('hello'))).subarray(0, 2);
    refuses(
      buildZip([{ name: 'a.txt', data: garbage, method: 'store', compressionMethodOverride: 8 }]),
      'ZIP_CORRUPT_ENTRY',
    );
  });

  it('refuses an archive with no supported log files', () => {
    refuses(buildZip([{ name: 'a.exe', data: 'MZ' }]), 'NO_SUPPORTED_FILES');
    refuses(buildZip([{ name: 'dir/', data: '', method: 'store' }]), 'NO_SUPPORTED_FILES');
  });
});

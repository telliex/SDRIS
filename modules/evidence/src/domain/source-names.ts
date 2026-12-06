/** Extensions of text-log files the importer accepts. A name with no extension is accepted (for example `dmesg`). */
const SUPPORTED_EXTENSIONS = new Set([
  'txt',
  'log',
  'out',
  'sel',
  'dmesg',
  'csv',
  'json',
  'md',
  'cfg',
  'conf',
  'xml',
  'yaml',
  'yml',
]);

export function isSupportedLogName(baseName: string): boolean {
  if (baseName === '' || baseName.length > 255) return false;
  const dot = baseName.lastIndexOf('.');
  if (dot <= 0) return !baseName.startsWith('.');
  return SUPPORTED_EXTENSIONS.has(baseName.slice(dot + 1).toLowerCase());
}

/**
 * A provenance label for an uploaded file: the last path segment only, bounded, without control characters. It is a
 * label, never a path: nothing is written to the file system under this name.
 */
export function provenanceName(raw: string): string | null {
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\\/g, '/');
  const base = cleaned.slice(cleaned.lastIndexOf('/') + 1).trim();
  if (base === '' || base === '.' || base === '..') return null;
  return base.slice(0, 255);
}

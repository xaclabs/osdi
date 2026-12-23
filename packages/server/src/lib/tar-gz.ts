import { defaultFetch } from '../cron/budget';

/**
 * Single-subrequest fetcher for `<org>/.osdi` configuration tarballs.
 *
 * Uses GitHub codeload (one HTTP request for the whole repository archive),
 * Web Streams DecompressionStream('gzip') and a pure-TS POSIX USTAR/PAX tar
 * reader. Cloudflare Workers and Node 24 both provide DecompressionStream.
 */

export const MAX_YAML_FILES = 256;
export const MAX_YAML_FILE_BYTES = 256 * 1024;
export const MAX_DECOMPRESSED_BYTES = 4 * 1024 * 1024;

const textDecoder = new TextDecoder('utf-8');

function concatChunks(chunks: Uint8Array[], totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function decompressGzipWithLimit(bytes: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  const decompressed = source.pipeThrough(
    new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
  );
  const reader = decompressed.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`Decompressed .osdi tarball exceeds ${maxBytes} bytes limit`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return concatChunks(chunks, total);
}

function fieldBytes(header: Uint8Array, start: number, length: number): Uint8Array {
  return header.subarray(start, start + length);
}

function parseTarString(header: Uint8Array, start: number, length: number): string {
  const bytes = fieldBytes(header, start, length);
  let end = bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) {
      end = i;
      break;
    }
  }
  return textDecoder.decode(bytes.subarray(0, end));
}

function parseTarOctal(header: Uint8Array, start: number, length: number): number {
  const bytes = fieldBytes(header, start, length);
  // GNU base-256 encoding uses the high bit of the first byte.
  if (bytes.length > 0 && (bytes[0] & 0x80) !== 0) {
    let value = 0;
    for (let i = 1; i < bytes.length; i++) {
      value = value * 256 + bytes[i];
    }
    return value;
  }
  let value = 0;
  let sawDigit = false;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte === 0 || byte === 0x20) {
      if (sawDigit) break;
      continue;
    }
    if (byte >= 0x30 && byte <= 0x37) {
      sawDigit = true;
      value = value * 8 + (byte - 0x30);
      continue;
    }
    throw new Error('Invalid octal value in tar header');
  }
  return value;
}

function isZeroBlock(block: Uint8Array): boolean {
  for (let i = 0; i < block.length; i++) {
    if (block[i] !== 0) return false;
  }
  return true;
}

function verifyTarChecksum(header: Uint8Array): void {
  const stored = parseTarOctal(header, 148, 8);
  if (stored === 0) return; // Tolerate minimal builders that leave checksum zeroed.
  let sum = 0;
  for (let i = 0; i < header.length; i++) {
    sum += i >= 148 && i < 156 ? 0x20 : header[i];
  }
  if (sum !== stored) {
    throw new Error('Invalid tar header checksum');
  }
}

function parsePaxRecords(data: Uint8Array): Record<string, string> {
  const records: Record<string, string> = {};
  let offset = 0;
  while (offset < data.length) {
    // Skip trailing NUL padding.
    if (data[offset] === 0) break;
    let space = -1;
    for (let i = offset; i < data.length && i < offset + 32; i++) {
      if (data[i] === 0x20) {
        space = i;
        break;
      }
    }
    if (space === -1) throw new Error('Invalid PAX extended header record');
    const lengthText = textDecoder.decode(data.subarray(offset, space));
    if (!/^\d+$/.test(lengthText)) throw new Error('Invalid PAX extended header length');
    const recordLength = Number(lengthText);
    if (!Number.isFinite(recordLength) || recordLength <= 0) {
      throw new Error('Invalid PAX extended header length');
    }
    const recordEnd = offset + recordLength;
    if (recordEnd > data.length) throw new Error('Truncated PAX extended header');
    const body = data.subarray(space + 1, recordEnd);
    const text = textDecoder.decode(body);
    const content = text.endsWith('\n') ? text.slice(0, -1) : text;
    const eq = content.indexOf('=');
    if (eq > 0) {
      const key = content.slice(0, eq);
      const value = content.slice(eq + 1);
      records[key] = value;
    }
    offset = recordEnd;
  }
  return records;
}

function pad512(size: number): number {
  return Math.ceil(size / 512) * 512;
}

function validateTarEntryPath(path: string): void {
  if (path.startsWith('/')) {
    throw new Error(`Tar entry path must be relative: ${path}`);
  }
  if (path.includes('\0')) {
    throw new Error('Tar entry path contains NUL byte');
  }
  const parts = path.split('/');
  if (parts.some((part) => part === '..')) {
    throw new Error(`Tar entry path traversal rejected: ${path}`);
  }
}

function stripRootComponent(path: string): string {
  const normalized = path.replace(/^\.\//, '');
  const parts = normalized.split('/').filter((part) => part.length > 0);
  if (parts.length <= 1) return '';
  return parts.slice(1).join('/');
}

function shouldIgnoreYamlPath(path: string): boolean {
  const parts = path.split('/');
  return parts.some((part) => part.startsWith('.'));
}

function isYamlPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.yaml') || lower.endsWith('.yml');
}

function entriesToRecord(files: Map<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const path of Array.from(files.keys()).sort()) {
    const value = files.get(path);
    if (value !== undefined) out[path] = value;
  }
  return out;
}

export async function extractYamlFilesFromTarGz(
  bytes: Uint8Array,
): Promise<Record<string, string>> {
  const data = await decompressGzipWithLimit(bytes, MAX_DECOMPRESSED_BYTES);
  const files = new Map<string, string>();
  let offset = 0;
  let pendingPax: Record<string, string> | null = null;
  let pendingLongName: string | null = null;
  const globalPax: Record<string, string> = {};

  while (offset + 512 <= data.length) {
    const header = data.subarray(offset, offset + 512);
    if (isZeroBlock(header)) break;
    verifyTarChecksum(header);

    const rawName = parseTarString(header, 0, 100);
    const prefix = parseTarString(header, 345, 155);
    const headerName = prefix ? `${prefix}/${rawName}` : rawName;
    const headerSize = parseTarOctal(header, 124, 12);
    const typeByte = header[156];
    const typeflag = typeByte === 0 ? '\0' : String.fromCharCode(typeByte);
    const headerLinkName = parseTarString(header, 157, 100);
    const dataStart = offset + 512;
    if (headerSize < 0 || dataStart + headerSize > data.length) {
      throw new Error('Truncated tar entry data');
    }

    if (typeflag === 'x' || typeflag === 'g') {
      const pax = parsePaxRecords(data.subarray(dataStart, dataStart + headerSize));
      if (typeflag === 'g') {
        Object.assign(globalPax, pax);
      } else {
        pendingPax = { ...(pendingPax ?? {}), ...pax };
      }
      offset = dataStart + pad512(headerSize);
      continue;
    }
    if (typeflag === 'L') {
      pendingLongName = textDecoder
        .decode(data.subarray(dataStart, dataStart + headerSize))
        .replace(/\0+$/, '');
      offset = dataStart + pad512(headerSize);
      continue;
    }
    if (typeflag === 'K') {
      // GNU long link target: the next link entry is rejected below anyway.
      offset = dataStart + pad512(headerSize);
      continue;
    }

    const effectivePax: Record<string, string> = { ...globalPax, ...(pendingPax ?? {}) };
    const name = pendingLongName ?? effectivePax.path ?? headerName;
    let size = headerSize;
    if (effectivePax.size !== undefined) {
      if (!/^\d+$/.test(effectivePax.size)) throw new Error('Invalid PAX size value');
      size = Number(effectivePax.size);
    }
    const linkName = effectivePax.linkpath ?? headerLinkName;
    pendingPax = null;
    pendingLongName = null;

    if (!Number.isFinite(size) || size < 0) throw new Error('Invalid tar entry size');
    if (dataStart + size > data.length) throw new Error('Truncated tar entry data');

    validateTarEntryPath(name);

    if (typeflag === '1' || typeflag === '2') {
      throw new Error(`Tar archive contains unsupported link entry (${linkName || name})`);
    }
    if (typeflag === '5' || (typeflag === '\0' && name.endsWith('/'))) {
      offset = dataStart + pad512(size);
      continue;
    }
    if (typeflag !== '0' && typeflag !== '\0') {
      throw new Error(`Tar archive contains unsupported entry type ${JSON.stringify(typeflag)}`);
    }

    const relativePath = stripRootComponent(name);
    if (relativePath !== '' && !shouldIgnoreYamlPath(relativePath) && isYamlPath(relativePath)) {
      if (files.size >= MAX_YAML_FILES && !files.has(relativePath)) {
        throw new Error(`Tar archive contains more than ${MAX_YAML_FILES} YAML files`);
      }
      if (size > MAX_YAML_FILE_BYTES) {
        throw new Error(
          `YAML file ${relativePath} exceeds ${MAX_YAML_FILE_BYTES} bytes limit (${size} bytes)`,
        );
      }
      const content = textDecoder.decode(data.subarray(dataStart, dataStart + size));
      files.set(relativePath, content);
    }
    offset = dataStart + pad512(size);
  }

  return entriesToRecord(files);
}

export interface FetchDotOsdiOptions {
  fetchImpl?: typeof fetch;
  token?: string | null;
}

export async function fetchDotOsdiYamlFiles(
  org: string,
  sha: string,
  opts: FetchDotOsdiOptions = {},
): Promise<Record<string, string>> {
  const fetchImpl = opts.fetchImpl ?? defaultFetch;
  const url = `https://codeload.github.com/${encodeURIComponent(org)}/.osdi/tar.gz/${encodeURIComponent(sha)}`;
  const headers: Record<string, string> = {
    'User-Agent': 'osdi-worker',
    Accept: 'application/gzip, application/octet-stream',
  };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const response = await fetchImpl(url, { method: 'GET', headers });
  if (!response.ok) {
    throw new Error(`Failed to fetch ${org}/.osdi tarball at ${sha}: HTTP ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return extractYamlFilesFromTarGz(bytes);
}

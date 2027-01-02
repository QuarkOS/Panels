export interface FastZipEntry {
  name: string;
  data: Uint8Array | string | Blob;
  /** Default true. Set false (STORE) for already-compressed entries like .3mf inside a .zip. */
  compress?: boolean;
}

export interface PreparedFastZipEntry {
  nameBytes: Uint8Array;
  uncompressedSize: number;
  compressedSize: number;
  crc: number;
  method: number;
  chunks: Uint8Array[];
  /** Populated only when neither node:zlib nor CompressionStream('deflate-raw') is available. */
  fallbackEntry?: FastZipEntry;
}

const textEncoder = new TextEncoder();

interface NodeZlibModule {
  crc32?: (data: Uint8Array) => number;
  deflateRaw: (
    buf: Uint8Array,
    options: { level?: number; chunkSize?: number; memLevel?: number },
    cb: (err: Error | null, result: Uint8Array) => void
  ) => void;
}

let cachedNodeZlib: NodeZlibModule | null | undefined = undefined;
function getNodeZlib(): NodeZlibModule | null {
  if (cachedNodeZlib !== undefined) return cachedNodeZlib;
  try {
    const proc = (globalThis as unknown as {
      process?: {
        versions?: { node?: string };
        getBuiltinModule?: (id: string) => unknown;
      };
    }).process;
    if (!proc?.versions?.node || typeof proc.getBuiltinModule !== 'function') {
      cachedNodeZlib = null;
      return null;
    }
    const mod = proc.getBuiltinModule('node:zlib') as NodeZlibModule | undefined;
    cachedNodeZlib = mod && typeof mod.deflateRaw === 'function' ? mod : null;
    return cachedNodeZlib;
  } catch {
    cachedNodeZlib = null;
    return null;
  }
}

// Slicing-by-8 IEEE 802.3 CRC-32 lookup tables (8 bytes per iteration)
const CRC_TABLES: Uint32Array[] = Array.from({ length: 8 }, () => new Uint32Array(256));
{
  const t0 = CRC_TABLES[0];
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t0[i] = c >>> 0;
  }
  for (let t = 1; t < 8; t++) {
    const prev = CRC_TABLES[t - 1];
    const curr = CRC_TABLES[t];
    for (let i = 0; i < 256; i++) {
      curr[i] = (t0[prev[i] & 0xff] ^ (prev[i] >>> 8)) >>> 0;
    }
  }
}
const CRC_T0 = CRC_TABLES[0];
const CRC_T1 = CRC_TABLES[1];
const CRC_T2 = CRC_TABLES[2];
const CRC_T3 = CRC_TABLES[3];
const CRC_T4 = CRC_TABLES[4];
const CRC_T5 = CRC_TABLES[5];
const CRC_T6 = CRC_TABLES[6];
const CRC_T7 = CRC_TABLES[7];

function crc32(bytes: Uint8Array): number {
  const nodeZlib = getNodeZlib();
  if (nodeZlib?.crc32) {
    return nodeZlib.crc32(bytes) >>> 0;
  }

  let crc = 0xffffffff;
  const len = bytes.length;
  let i = 0;
  const limit8 = len - 7;
  while (i < limit8) {
    const b0 = (crc ^ bytes[i]) & 0xff;
    const b1 = ((crc >>> 8) ^ bytes[i + 1]) & 0xff;
    const b2 = ((crc >>> 16) ^ bytes[i + 2]) & 0xff;
    const b3 = ((crc >>> 24) ^ bytes[i + 3]) & 0xff;
    crc =
      CRC_T7[b0] ^
      CRC_T6[b1] ^
      CRC_T5[b2] ^
      CRC_T4[b3] ^
      CRC_T3[bytes[i + 4]] ^
      CRC_T2[bytes[i + 5]] ^
      CRC_T1[bytes[i + 6]] ^
      CRC_T0[bytes[i + 7]];
    i += 8;
  }
  while (i < len) {
    crc = CRC_T0[(crc ^ bytes[i++]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

let cachedSupportsDeflateRaw: boolean | null = null;
function supportsNativeDeflateRaw(): boolean {
  if (getNodeZlib() !== null) return true;
  if (cachedSupportsDeflateRaw !== null) return cachedSupportsDeflateRaw;
  try {
    if (typeof CompressionStream === 'undefined') {
      cachedSupportsDeflateRaw = false;
      return false;
    }
    new CompressionStream('deflate-raw');
    cachedSupportsDeflateRaw = true;
    return true;
  } catch {
    cachedSupportsDeflateRaw = false;
    return false;
  }
}

async function deflateRawNativeChunks(raw: Uint8Array): Promise<{ chunks: Uint8Array[]; totalLen: number }> {
  const nodeZlib = getNodeZlib();
  if (nodeZlib) {
    const compressed = await new Promise<Uint8Array>((resolve, reject) => {
      nodeZlib.deflateRaw(raw, { level: 1, chunkSize: 1024 * 1024, memLevel: 9 }, (err, result) => {
        if (err) reject(err);
        else resolve(new Uint8Array(result.buffer, result.byteOffset, result.byteLength));
      });
    });
    return { chunks: [compressed], totalLen: compressed.byteLength };
  }

  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  const writePromise = writer.write(raw as Uint8Array<ArrayBuffer>).then(() => writer.close());
  // Observe rejections early so an error during reader.read() never leaves an unhandled rejection
  writePromise.catch(() => undefined);

  const reader = cs.readable.getReader();
  const chunks: Uint8Array[] = [];
  let totalLen = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      totalLen += value.byteLength;
    }
    await writePromise;
    return { chunks, totalLen };
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    await writer.abort(err).catch(() => undefined);
    await writePromise.catch(() => undefined);
    throw err;
  }
}

async function toUint8Array(data: Uint8Array | string | Blob): Promise<Uint8Array> {
  if (data instanceof Uint8Array) return data;
  if (typeof data === 'string') return textEncoder.encode(data);
  return new Uint8Array(await data.arrayBuffer());
}

function compressPreparedRaw(
  nameBytes: Uint8Array,
  raw: Uint8Array,
  compress: boolean | undefined
): Promise<PreparedFastZipEntry> {
  const shouldCompress = compress !== false && raw.byteLength > 64;
  if (!shouldCompress) {
    const crc = crc32(raw);
    return Promise.resolve({
      nameBytes,
      uncompressedSize: raw.byteLength,
      compressedSize: raw.byteLength,
      crc,
      method: 0,
      chunks: [raw],
    });
  }
  // Dispatch background deflate synchronously first so compression starts immediately,
  // then compute CRC-32 on the JS thread in a microtask while libuv/browser threads compress.
  const deflatePromise = deflateRawNativeChunks(raw);
  const crcPromise = Promise.resolve().then(() => crc32(raw));
  return Promise.all([deflatePromise, crcPromise]).then(([{ chunks, totalLen }, crc]) => ({
    nameBytes,
    uncompressedSize: raw.byteLength,
    compressedSize: totalLen,
    crc,
    method: 8,
    chunks,
  }));
}

/**
 * Prepare and compress a single ZIP entry asynchronously.
 * For Uint8Array and string inputs, kicks off background compression synchronously
 * (without yielding to a microtask first) so XML serialization of subsequent entries
 * overlaps immediately with libuv/browser compression threads.
 */
export function prepareFastZipEntry(entry: FastZipEntry): Promise<PreparedFastZipEntry> {
  if (!supportsNativeDeflateRaw()) {
    return Promise.resolve({
      nameBytes: new Uint8Array(0),
      uncompressedSize: 0,
      compressedSize: 0,
      crc: 0,
      method: 0,
      chunks: [],
      fallbackEntry: entry,
    });
  }

  const nameBytes = textEncoder.encode(entry.name);
  if (entry.data instanceof Uint8Array) {
    return compressPreparedRaw(nameBytes, entry.data, entry.compress);
  }
  if (typeof entry.data === 'string') {
    return compressPreparedRaw(nameBytes, textEncoder.encode(entry.data), entry.compress);
  }
  return toUint8Array(entry.data).then((raw) => compressPreparedRaw(nameBytes, raw, entry.compress));
}

const MAX_ZIP32_ENTRIES = 0xffff;
const MAX_ZIP32_NAME_BYTES = 0xffff;
const MAX_ZIP32_SIZE = 0xffffffff;

function writeLocalFileHeader(
  view: DataView,
  buf: Uint8Array,
  pos: number,
  item: PreparedFastZipEntry
): void {
  const nameLen = item.nameBytes.byteLength;
  view.setUint32(pos, 0x04034b50, true); // Local file header signature
  view.setUint16(pos + 4, 20, true); // Version needed (2.0)
  view.setUint16(pos + 6, 0x0800, true); // UTF-8 filename flag
  view.setUint16(pos + 8, item.method, true); // Compression method (0=STORE, 8=DEFLATE)
  view.setUint16(pos + 10, 0, true); // Mod time
  view.setUint16(pos + 12, 0x5421, true); // Mod date
  view.setUint32(pos + 14, item.crc, true);
  view.setUint32(pos + 18, item.compressedSize, true);
  view.setUint32(pos + 22, item.uncompressedSize, true);
  view.setUint16(pos + 26, nameLen, true);
  view.setUint16(pos + 28, 0, true); // Extra field length
  buf.set(item.nameBytes, pos + 30);
}

function writeCentralDirectoryAndEocd(
  view: DataView,
  buf: Uint8Array,
  startPos: number,
  prepared: PreparedFastZipEntry[],
  localOffsets: Uint32Array,
  cdStart: number,
  cdTotal: number
): void {
  const count = prepared.length;
  let pos = startPos;
  for (let i = 0; i < count; i++) {
    const item = prepared[i];
    const nameLen = item.nameBytes.byteLength;
    view.setUint32(pos, 0x02014b50, true); // Central directory signature
    view.setUint16(pos + 4, 20, true); // Version made by
    view.setUint16(pos + 6, 20, true); // Version needed
    view.setUint16(pos + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(pos + 10, item.method, true);
    view.setUint16(pos + 12, 0, true);
    view.setUint16(pos + 14, 0x5421, true);
    view.setUint32(pos + 16, item.crc, true);
    view.setUint32(pos + 20, item.compressedSize, true);
    view.setUint32(pos + 24, item.uncompressedSize, true);
    view.setUint16(pos + 28, nameLen, true);
    view.setUint16(pos + 30, 0, true); // Extra len
    view.setUint16(pos + 32, 0, true); // Comment len
    view.setUint16(pos + 34, 0, true); // Disk number
    view.setUint16(pos + 36, 0, true); // Internal attrs
    view.setUint32(pos + 38, 0, true); // External attrs
    view.setUint32(pos + 42, localOffsets[i], true);
    pos += 46;
    buf.set(item.nameBytes, pos);
    pos += nameLen;
  }

  // Write End of Central Directory record
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, count, true);
  view.setUint16(pos + 10, count, true);
  view.setUint32(pos + 12, cdTotal, true);
  view.setUint32(pos + 16, cdStart, true);
  view.setUint16(pos + 20, 0, true);
}

function computeZip32Layout(prepared: PreparedFastZipEntry[]): {
  localOffsets: Uint32Array;
  cdStart: number;
  cdTotal: number;
  totalLen: number;
} {
  const count = prepared.length;
  if (count > MAX_ZIP32_ENTRIES) {
    throw new RangeError(`ZIP archive entry count (${count}) exceeds ZIP32 limit of ${MAX_ZIP32_ENTRIES}.`);
  }
  const localOffsets = new Uint32Array(count);
  let cdTotal = 0;
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const item = prepared[i];
    const nameLen = item.nameBytes.byteLength;
    if (nameLen > MAX_ZIP32_NAME_BYTES) {
      throw new RangeError(
        `ZIP entry filename length (${nameLen} bytes) exceeds ZIP32 limit of ${MAX_ZIP32_NAME_BYTES}.`
      );
    }
    if (item.compressedSize > MAX_ZIP32_SIZE || item.uncompressedSize > MAX_ZIP32_SIZE) {
      throw new RangeError('ZIP entry size exceeds ZIP32 4 GiB limit.');
    }
    if (offset > MAX_ZIP32_SIZE) {
      throw new RangeError('ZIP archive offset exceeds ZIP32 4 GiB limit.');
    }
    localOffsets[i] = offset;
    offset += 30 + nameLen + item.compressedSize;
    cdTotal += 46 + nameLen;
    if (
      offset > MAX_ZIP32_SIZE ||
      cdTotal > MAX_ZIP32_SIZE ||
      offset + cdTotal + 22 > MAX_ZIP32_SIZE
    ) {
      throw new RangeError('ZIP archive size exceeds ZIP32 4 GiB limit.');
    }
  }
  return { localOffsets, cdStart: offset, cdTotal, totalLen: offset + cdTotal + 22 };
}

async function assembleFallbackJsZip(prepared: PreparedFastZipEntry[]) {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  for (const item of prepared) {
    const entry = item.fallbackEntry;
    if (!entry) continue;
    zip.file(entry.name, entry.data, {
      compression: entry.compress === false ? 'STORE' : 'DEFLATE',
      compressionOptions: { level: 1 },
    });
  }
  return zip;
}

/**
 * Assemble already-prepared entries directly into a single exact-sized Uint8Array
 * without creating an intermediate Blob (avoiding Blob -> ArrayBuffer round-trip copies).
 */
export async function assembleFastZipBytes(
  prepared: PreparedFastZipEntry[]
): Promise<Uint8Array<ArrayBuffer>> {
  if (prepared.some((p) => p.fallbackEntry !== undefined)) {
    const zip = await assembleFallbackJsZip(prepared);
    return (await zip.generateAsync({ type: 'uint8array' })) as Uint8Array<ArrayBuffer>;
  }

  const { localOffsets, cdStart, cdTotal, totalLen } = computeZip32Layout(prepared);
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  let pos = 0;

  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i];
    writeLocalFileHeader(view, out, pos, item);
    pos += 30 + item.nameBytes.byteLength;
    for (let c = 0; c < item.chunks.length; c++) {
      const chunk = item.chunks[c];
      out.set(chunk, pos);
      pos += chunk.byteLength;
    }
  }

  writeCentralDirectoryAndEocd(view, out, cdStart, prepared, localOffsets, cdStart, cdTotal);
  return out;
}

/**
 * Assemble already-prepared entries into a standards-compliant ZIP Blob using
 * zero-copy Blob part arrays (avoiding copying compressed payloads into one buffer).
 */
export async function assembleFastZipBlob(prepared: PreparedFastZipEntry[]): Promise<Blob> {
  if (prepared.some((p) => p.fallbackEntry !== undefined)) {
    const zip = await assembleFallbackJsZip(prepared);
    return zip.generateAsync({ type: 'blob' });
  }

  const { localOffsets, cdStart, cdTotal } = computeZip32Layout(prepared);
  const blobParts: BlobPart[] = [];

  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i];
    const header = new Uint8Array(30 + item.nameBytes.byteLength);
    writeLocalFileHeader(new DataView(header.buffer), header, 0, item);
    blobParts.push(header);
    for (let c = 0; c < item.chunks.length; c++) {
      blobParts.push(item.chunks[c] as Uint8Array<ArrayBuffer>);
    }
  }

  const tail = new Uint8Array(cdTotal + 22);
  writeCentralDirectoryAndEocd(
    new DataView(tail.buffer),
    tail,
    0,
    prepared,
    localOffsets,
    cdStart,
    cdTotal
  );
  blobParts.push(tail);
  return new Blob(blobParts, { type: 'application/zip' });
}

/**
 * Build a standards-compliant ZIP archive Blob using native C/zlib
 * (`node:zlib` level-1 deflate in Node or `CompressionStream('deflate-raw')` in browsers)
 * with parallel entry compression and zero-copy STORE/Blob assembly.
 * Falls back transparently to dynamically-imported JSZip if unavailable.
 */
export async function buildFastZipBlob(entries: FastZipEntry[]): Promise<Blob> {
  const hasBlob =
    typeof Blob !== 'undefined' && entries.some((entry) => entry.data instanceof Blob);
  if (hasBlob) {
    const prepared: PreparedFastZipEntry[] = [];
    for (const entry of entries) {
      prepared.push(await prepareFastZipEntry(entry));
    }
    return assembleFastZipBlob(prepared);
  }
  const prepared = await Promise.all(entries.map(prepareFastZipEntry));
  return assembleFastZipBlob(prepared);
}

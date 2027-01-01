import JSZip from 'jszip';

export interface FastZipEntry {
  name: string;
  data: Uint8Array | string | Blob;
  /** Default true. Set false (STORE) for already-compressed entries like .3mf inside a .zip. */
  compress?: boolean;
}

const textEncoder = new TextEncoder();

// Slicing-by-4 IEEE 802.3 CRC-32 lookup tables (4 bytes per iteration)
const CRC_T0 = new Uint32Array(256);
const CRC_T1 = new Uint32Array(256);
const CRC_T2 = new Uint32Array(256);
const CRC_T3 = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_T0[i] = c >>> 0;
}
for (let i = 0; i < 256; i++) {
  const c1 = CRC_T0[CRC_T0[i] & 0xff] ^ (CRC_T0[i] >>> 8);
  const c2 = CRC_T0[c1 & 0xff] ^ (c1 >>> 8);
  const c3 = CRC_T0[c2 & 0xff] ^ (c2 >>> 8);
  CRC_T1[i] = c1 >>> 0;
  CRC_T2[i] = c2 >>> 0;
  CRC_T3[i] = c3 >>> 0;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  const len = bytes.length;
  let i = 0;
  const limit = len - 3;
  while (i < limit) {
    const b0 = (crc ^ bytes[i]) & 0xff;
    const b1 = ((crc >>> 8) ^ bytes[i + 1]) & 0xff;
    const b2 = ((crc >>> 16) ^ bytes[i + 2]) & 0xff;
    const b3 = ((crc >>> 24) ^ bytes[i + 3]) & 0xff;
    crc = CRC_T3[b0] ^ CRC_T2[b1] ^ CRC_T1[b2] ^ CRC_T0[b3];
    i += 4;
  }
  while (i < len) {
    crc = CRC_T0[(crc ^ bytes[i++]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

let cachedSupportsDeflateRaw: boolean | null = null;
function supportsNativeDeflateRaw(): boolean {
  if (cachedSupportsDeflateRaw !== null) return cachedSupportsDeflateRaw;
  try {
    if (typeof CompressionStream === 'undefined') {
      cachedSupportsDeflateRaw = false;
      return false;
    }
    // Verify 'deflate-raw' is supported by this runtime
    new CompressionStream('deflate-raw');
    cachedSupportsDeflateRaw = true;
    return true;
  } catch {
    cachedSupportsDeflateRaw = false;
    return false;
  }
}

async function deflateRawNative(raw: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  const writePromise = writer.write(raw as Uint8Array<ArrayBuffer>).then(() => writer.close());

  const reader = cs.readable.getReader();
  const chunks: Uint8Array[] = [];
  let totalLen = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    totalLen += value.byteLength;
  }
  await writePromise;

  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(totalLen);
  let off = 0;
  for (const ch of chunks) {
    out.set(ch, off);
    off += ch.byteLength;
  }
  return out;
}

async function toUint8Array(data: Uint8Array | string | Blob): Promise<Uint8Array> {
  if (data instanceof Uint8Array) return data;
  if (typeof data === 'string') return textEncoder.encode(data);
  return new Uint8Array(await data.arrayBuffer());
}

/**
 * Build a standards-compliant ZIP archive Blob using native C/zlib
 * `CompressionStream('deflate-raw')` with parallel entry compression and
 * zero-copy STORE support for already-compressed payloads.
 * Falls back transparently to JSZip if `CompressionStream('deflate-raw')` is unavailable.
 */
export async function buildFastZipBlob(entries: FastZipEntry[]): Promise<Blob> {
  if (!supportsNativeDeflateRaw()) {
    const zip = new JSZip();
    for (const entry of entries) {
      zip.file(entry.name, entry.data, {
        compression: entry.compress === false ? 'STORE' : 'DEFLATE',
        compressionOptions: { level: 1 },
      });
    }
    return zip.generateAsync({ type: 'blob' });
  }

  // Prepare & compress all entries in parallel
  const prepared = await Promise.all(
    entries.map(async (entry) => {
      const nameBytes = textEncoder.encode(entry.name);
      const raw = await toUint8Array(entry.data);
      const crc = crc32(raw);
      const shouldCompress = entry.compress !== false && raw.byteLength > 64;
      const payload = shouldCompress ? await deflateRawNative(raw) : raw;
      const method = shouldCompress ? 8 : 0;
      return {
        nameBytes,
        uncompressedSize: raw.byteLength,
        compressedSize: payload.byteLength,
        crc,
        method,
        payload,
      };
    })
  );

  // Compute exact total ZIP size
  let localTotal = 0;
  let cdTotal = 0;
  for (const item of prepared) {
    localTotal += 30 + item.nameBytes.byteLength + item.compressedSize;
    cdTotal += 46 + item.nameBytes.byteLength;
  }
  const totalSize = localTotal + cdTotal + 22;

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  let pos = 0;
  const localOffsets = new Uint32Array(prepared.length);

  // Write local file headers + data
  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i];
    localOffsets[i] = pos;
    view.setUint32(pos, 0x04034b50, true); // Local file header signature
    view.setUint16(pos + 4, 20, true); // Version needed (2.0)
    view.setUint16(pos + 6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(pos + 8, item.method, true); // Compression method (0=STORE, 8=DEFLATE)
    view.setUint16(pos + 10, 0, true); // Mod time
    view.setUint16(pos + 12, 0x5421, true); // Mod date
    view.setUint32(pos + 14, item.crc, true);
    view.setUint32(pos + 18, item.compressedSize, true);
    view.setUint32(pos + 22, item.uncompressedSize, true);
    view.setUint16(pos + 26, item.nameBytes.byteLength, true);
    view.setUint16(pos + 28, 0, true); // Extra field length
    pos += 30;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.byteLength;
    out.set(item.payload, pos);
    pos += item.compressedSize;
  }

  // Write central directory headers
  const cdStart = pos;
  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i];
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
    view.setUint16(pos + 28, item.nameBytes.byteLength, true);
    view.setUint16(pos + 30, 0, true); // Extra len
    view.setUint16(pos + 32, 0, true); // Comment len
    view.setUint16(pos + 34, 0, true); // Disk number
    view.setUint16(pos + 36, 0, true); // Internal attrs
    view.setUint32(pos + 38, 0, true); // External attrs
    view.setUint32(pos + 42, localOffsets[i], true);
    pos += 46;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.byteLength;
  }

  // Write End of Central Directory record
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, cdTotal, true);
  view.setUint32(pos + 16, cdStart, true);
  view.setUint16(pos + 20, 0, true);

  return new Blob([out], { type: 'application/zip' });
}

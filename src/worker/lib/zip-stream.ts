/**
 * Zero-dependency, zero-buffer streaming ZIP (PKZIP 2.0 STORE mode with data descriptors)
 * designed for Cloudflare Workers & R2 ReadableStreams.
 */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Update(crc: number, chunk: Uint8Array): number {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < chunk.length; i++) {
    c = CRC32_TABLE[(c ^ chunk[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getUTCMonth() + 1) & 0x0f) << 5) |
    (date.getUTCDate() & 0x1f);
  const dosTime =
    ((date.getUTCHours() & 0x1f) << 11) |
    ((date.getUTCMinutes() & 0x3f) << 5) |
    ((date.getUTCSeconds() >> 1) & 0x1f);
  return { dosTime, dosDate };
}

export interface ZipStreamEntry {
  name: string;
  modified?: Date;
  openStream: () => Promise<ReadableStream<Uint8Array> | null>;
}

interface CentralDirRecord {
  nameBytes: Uint8Array;
  crc: number;
  size: number;
  offset: number;
  dosTime: number;
  dosDate: number;
}

export function createZipStream(entries: ZipStreamEntry[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const centralDir: CentralDirRecord[] = [];
      let offset = 0;

      try {
        for (const entry of entries) {
          const stream = await entry.openStream();
          if (!stream) continue;

          const nameBytes = encoder.encode(entry.name);
          const { dosTime, dosDate } = toDosTimeDate(entry.modified ?? new Date());
          const localHeaderOffset = offset;

          // Local file header (30 bytes + filename)
          const localHeader = new Uint8Array(30 + nameBytes.length);
          const lv = new DataView(localHeader.buffer);
          lv.setUint32(0, 0x04034b50, true); // local file header signature
          lv.setUint16(4, 20, true); // version needed: 2.0
          lv.setUint16(6, 0x0808, true); // bit 3 (data descriptor) + bit 11 (UTF-8)
          lv.setUint16(8, 0, true); // compression: STORE
          lv.setUint16(10, dosTime, true);
          lv.setUint16(12, dosDate, true);
          lv.setUint32(14, 0, true); // crc32 in descriptor
          lv.setUint32(18, 0, true); // compressed size in descriptor
          lv.setUint32(22, 0, true); // uncompressed size in descriptor
          lv.setUint16(26, nameBytes.length, true);
          lv.setUint16(28, 0, true); // extra field length
          localHeader.set(nameBytes, 30);

          controller.enqueue(localHeader);
          offset += localHeader.byteLength;

          let crc = 0;
          let size = 0;
          const reader = stream.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              crc = crc32Update(crc, value);
              size += value.byteLength;
              offset += value.byteLength;
              controller.enqueue(value);
            }
          }

          // Data descriptor (16 bytes)
          const descriptor = new Uint8Array(16);
          const dv = new DataView(descriptor.buffer);
          dv.setUint32(0, 0x08074b50, true);
          dv.setUint32(4, crc, true);
          dv.setUint32(8, size, true);
          dv.setUint32(12, size, true);
          controller.enqueue(descriptor);
          offset += descriptor.byteLength;

          centralDir.push({
            nameBytes,
            crc,
            size,
            offset: localHeaderOffset,
            dosTime,
            dosDate,
          });
        }

        const cdStartOffset = offset;
        let cdSize = 0;

        for (const rec of centralDir) {
          const cdHeader = new Uint8Array(46 + rec.nameBytes.length);
          const cv = new DataView(cdHeader.buffer);
          cv.setUint32(0, 0x02014b50, true); // central file header signature
          cv.setUint16(4, 20, true); // version made by
          cv.setUint16(6, 20, true); // version needed
          cv.setUint16(8, 0x0808, true); // flags
          cv.setUint16(10, 0, true); // method: STORE
          cv.setUint16(12, rec.dosTime, true);
          cv.setUint16(14, rec.dosDate, true);
          cv.setUint32(16, rec.crc, true);
          cv.setUint32(20, rec.size, true);
          cv.setUint32(24, rec.size, true);
          cv.setUint16(28, rec.nameBytes.length, true);
          cv.setUint16(30, 0, true); // extra length
          cv.setUint16(32, 0, true); // comment length
          cv.setUint16(34, 0, true); // disk number start
          cv.setUint16(36, 0, true); // internal attrs
          cv.setUint32(38, 0, true); // external attrs
          cv.setUint32(42, rec.offset, true); // relative offset of local header
          cdHeader.set(rec.nameBytes, 46);

          controller.enqueue(cdHeader);
          cdSize += cdHeader.byteLength;
        }

        // End of central directory record (22 bytes)
        const eocd = new Uint8Array(22);
        const ev = new DataView(eocd.buffer);
        ev.setUint32(0, 0x06054b50, true);
        ev.setUint16(4, 0, true);
        ev.setUint16(6, 0, true);
        ev.setUint16(8, centralDir.length, true);
        ev.setUint16(10, centralDir.length, true);
        ev.setUint32(12, cdSize, true);
        ev.setUint32(16, cdStartOffset, true);
        ev.setUint16(20, 0, true);
        controller.enqueue(eocd);

        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });
}

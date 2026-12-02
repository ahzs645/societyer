/**
 * Reads entries of a backup ZIP stored as pieces (convex/workspaceImportJob.ts)
 * with the checks the browser's reader makes, plus CRC-32 and deflate bounded
 * by each entry's recorded size (a ZIP bomb stops at that size). Node only
 * (node:zlib), so only that action imports it; checked by scripts/check-workspace-import-zip.ts.
 */
import { inflateRawSync } from "node:zlib";
import { crc32, zipEntryRange, ZipFormatError, type ZipReaderEntry } from "../../src/lib/zipStream";
import type { ChunkedZipSource, StoredChunk } from "./chunkedZip";
import { BackupFormatError, type BackupEntryReader } from "./appBackup";

export type StoredEntryReader = BackupEntryReader & { blob(name: string, type?: string): Promise<Blob> };

/** Reads entries of the stored ZIP with the checks the browser's reader makes, plus CRC-32 and bounded deflate. */
export function entryReader<C extends StoredChunk>(source: ChunkedZipSource<C>, entries: Map<string, ZipReaderEntry>): StoredEntryReader {
  const entry = (name: string) => {
    const found = entries.get(name);
    if (!found || found.dir) throw new BackupFormatError(`The backup has no ${name}.`);
    if (found.method !== 0 && found.method !== 8) throw new ZipFormatError("A ZIP entry uses an unsupported compression method.");
    return found;
  };
  const inflate = (found: ZipReaderEntry, compressed: Uint8Array) => {
    if (found.method === 0) return compressed;
    try {
      // Never more than the entry says it holds: a ZIP bomb stops here.
      return new Uint8Array(inflateRawSync(compressed, { maxOutputLength: Math.max(1, found.size) }));
    } catch {
      throw new ZipFormatError("A ZIP entry could not be decompressed or expands beyond its recorded size.");
    }
  };
  return {
    names: () => [...entries.values()].filter((found) => !found.dir).map((found) => found.name),
    size: (name) => {
      const found = entries.get(name);
      return found && !found.dir ? found.size : undefined;
    },
    async read(name) {
      const found = entry(name);
      const { start, end } = await zipEntryRange(source, found);
      const bytes = inflate(found, await source.bytes(start, end));
      if (bytes.length !== found.size) throw new ZipFormatError("A ZIP entry is not the size it records.");
      if (crc32(bytes) !== found.crc) throw new ZipFormatError("A ZIP entry failed its CRC check.");
      return bytes;
    },
    async blob(name, type) {
      const found = entry(name);
      const { start, end } = await zipEntryRange(source, found);
      if (found.method === 0) {
        if (end - start !== found.size) throw new ZipFormatError("A ZIP entry is not the size it records.");
        return source.blob(start, end, type);
      }
      const bytes = inflate(found, await source.bytes(start, end));
      if (bytes.length !== found.size) throw new ZipFormatError("A ZIP entry is not the size it records.");
      return new Blob([bytes as BlobPart], type ? { type } : {});
    },
  };
}

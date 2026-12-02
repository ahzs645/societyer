/**
 * A backup ZIP stored as fixed-size pieces (the server-side import,
 * convex/workspaceImportJob.ts), read like one file: `slice()` for the ZIP
 * reader (src/lib/zipStream.ts `openZip`), `bytes()` for an entry's bytes and
 * `blob()` for a stored file passed on without copying it.
 *
 * Only the pieces a read touches are loaded, and a few recent ones are kept, so
 * memory stays near one entry plus a few pieces whatever the archive's size.
 * Every range is checked against the archive's size; the reader on top checks
 * entry sizes, paths and checksums (shared/workspaceTransfer/appBackup.ts).
 */
import type { ZipSource } from "../../src/lib/zipStream";

export type StoredChunk = { index: number; size: number };

export class ChunkedZipSource<C extends StoredChunk> implements ZipSource {
  private readonly cache = new Map<number, Blob>();

  constructor(
    private readonly chunks: C[],
    readonly size: number,
    private readonly chunkBytes: number,
    private readonly load: (chunk: C) => Promise<Blob>,
    private readonly keep = 4,
  ) {
    const sorted = [...chunks].sort((a, b) => a.index - b.index);
    let total = 0;
    sorted.forEach((chunk, position) => {
      if (chunk.index !== position || (position < sorted.length - 1 && chunk.size !== chunkBytes)) throw new Error("The uploaded backup is incomplete.");
      total += chunk.size;
    });
    if (total !== size) throw new Error("The uploaded backup is incomplete.");
    this.chunks = sorted;
  }

  private async piece(index: number, cache: boolean): Promise<Blob> {
    const cached = this.cache.get(index);
    if (cached) {
      this.cache.delete(index);
      this.cache.set(index, cached);
      return cached;
    }
    const chunk = this.chunks[index];
    const blob = await this.load(chunk);
    if (blob.size !== chunk.size) throw new Error("A piece of the uploaded backup has the wrong size.");
    if (cache) {
      this.cache.set(index, blob);
      while (this.cache.size > this.keep) this.cache.delete(this.cache.keys().next().value as number);
    }
    return blob;
  }

  private range(start: number, end: number) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > this.size) throw new Error("A read past the end of the backup.");
  }

  /** The bytes of [start, end) as Blob parts (no copy). `cache` keeps the pieces for nearby reads. */
  private async parts(start: number, end: number, cache: boolean): Promise<Blob[]> {
    this.range(start, end);
    const parts: Blob[] = [];
    for (let index = Math.floor(start / this.chunkBytes); index * this.chunkBytes < end; index++) {
      const base = index * this.chunkBytes;
      const piece = await this.piece(index, cache);
      parts.push(piece.slice(Math.max(0, start - base), Math.min(piece.size, end - base)));
    }
    return parts;
  }

  async bytes(start: number, end: number): Promise<Uint8Array> {
    const out = new Uint8Array(end - start);
    let offset = 0;
    for (const part of await this.parts(start, end, true)) {
      out.set(new Uint8Array(await part.arrayBuffer()), offset);
      offset += part.size;
    }
    return out;
  }

  /** [start, end) as one Blob built from the pieces' own Blobs (large stored files aren't copied or cached). */
  async blob(start: number, end: number, type?: string): Promise<Blob> {
    return new Blob(await this.parts(start, end, false), type ? { type } : {});
  }

  slice(start = 0, end = this.size) {
    const from = Math.max(0, Math.min(start, this.size));
    const to = Math.max(from, Math.min(end, this.size));
    return { arrayBuffer: async () => (await this.bytes(from, to)).buffer as ArrayBuffer };
  }
}

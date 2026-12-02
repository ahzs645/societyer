/**
 * The server-side backup import reads the uploaded ZIP from its stored pieces
 * (shared/workspaceTransfer/chunkedZip.ts, shared/workspaceTransfer/storedZipReader.ts).
 * Checks that it reads entries exactly across piece boundaries, refuses an
 * incomplete upload and reads past the end, and stops a ZIP bomb (an entry that
 * inflates past its recorded size) and a tampered CRC.
 *
 * Run: ./node_modules/.bin/tsx scripts/check-workspace-import-zip.ts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { openZip, StreamingZipWriter } from "../src/lib/zipStream";
import { ChunkedZipSource } from "../shared/workspaceTransfer/chunkedZip";
import { entryReader } from "../shared/workspaceTransfer/storedZipReader";

const PIECE = 7 * 1024;
type Piece = { index: number; size: number; blob: Blob };

function split(bytes: Uint8Array): Piece[] {
  const pieces: Piece[] = [];
  for (let start = 0, index = 0; start < bytes.length; start += PIECE, index++) {
    const part = bytes.slice(start, start + PIECE);
    pieces.push({ index, size: part.length, blob: new Blob([part]) });
  }
  return pieces;
}

function open(bytes: Uint8Array, pieces = split(bytes)) {
  let loads = 0;
  const source = new ChunkedZipSource(pieces, bytes.length, PIECE, async (piece) => { loads++; return piece.blob; }, 4);
  return { source, loads: () => loads };
}

/** The offset of the central-directory header for `name`. */
function centralHeader(bytes: Uint8Array, name: string): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const wanted = new TextEncoder().encode(name);
  for (let offset = 0; offset + 46 <= bytes.length; offset++) {
    if (view.getUint32(offset, true) !== 0x02014b50) continue;
    const length = view.getUint16(offset + 28, true);
    if (length === wanted.length && wanted.every((byte, index) => bytes[offset + 46 + index] === byte)) return offset;
  }
  throw new Error(`no central header for ${name}`);
}

const records = new TextEncoder().encode(JSON.stringify({ rows: Array.from({ length: 2000 }, (_, index) => ({ id: `row-${index}`, note: "a".repeat(20) })) }));
const stored = new Uint8Array(randomBytes(40_000));
const writer = new StreamingZipWriter();
await writer.add("records.json", records);
await writer.add("files/scan.bin", stored, { compress: false });
const zip = new Uint8Array(await writer.finish().arrayBuffer());
assert.ok(zip.length > PIECE * 3, "the archive spans several pieces");

// Reads across piece boundaries match the original, compressed and stored.
{
  const { source } = open(zip);
  const reader = entryReader(source, await openZip(source));
  assert.deepEqual(reader.names().sort(), ["files/scan.bin", "records.json"]);
  assert.deepEqual(await reader.read("records.json"), records);
  assert.deepEqual(await reader.read("files/scan.bin"), stored);
  assert.deepEqual(new Uint8Array(await (await reader.blob("files/scan.bin", "application/pdf")).arrayBuffer()), stored);
  await assert.rejects(reader.read("files/missing.bin"), /has no files\/missing.bin/);
}

// An incomplete or inconsistent upload is refused before anything is read.
assert.throws(() => open(zip, split(zip).slice(1)), /incomplete/);
assert.throws(() => open(zip, split(zip).slice(0, -1)), /incomplete/);
assert.throws(() => new ChunkedZipSource(split(zip).map((piece, index) => index === 0 ? { ...piece, size: piece.size - 1 } : piece), zip.length, PIECE, async (piece) => piece.blob), /incomplete/);
{
  const { source } = open(zip);
  await assert.rejects(source.bytes(0, zip.length + 1), /past the end/);
  await assert.rejects(source.bytes(-1, 4), /past the end/);
  const lying = new ChunkedZipSource(split(zip), zip.length, PIECE, async (piece) => piece.index === 1 ? piece.blob.slice(1) : piece.blob);
  await assert.rejects(lying.bytes(PIECE, PIECE + 10), /wrong size/);
}

// A ZIP bomb: the entry inflates past the size it records, and stops there.
{
  const bomb = zip.slice();
  const header = centralHeader(bomb, "records.json");
  new DataView(bomb.buffer).setUint32(header + 24, 100, true);
  const { source } = open(bomb);
  const reader = entryReader(source, await openZip(source));
  await assert.rejects(reader.read("records.json"), /expands beyond its recorded size/);
}

// A tampered CRC is caught (compressed and stored entries).
for (const name of ["records.json", "files/scan.bin"]) {
  const tampered = zip.slice();
  const header = centralHeader(tampered, name);
  const view = new DataView(tampered.buffer);
  view.setUint32(header + 16, view.getUint32(header + 16, true) ^ 1, true);
  const { source } = open(tampered);
  const reader = entryReader(source, await openZip(source));
  await assert.rejects(reader.read(name), /CRC check/);
}

// Only the pieces a read touches are loaded, and a few are kept.
{
  const { source, loads } = open(zip);
  await source.bytes(0, 10);
  await source.bytes(5, 20);
  assert.equal(loads(), 1, "a second read in the same piece is served from the cache");
}

console.log(`workspace import zip: ${zip.length} bytes in ${split(zip).length} pieces read exactly; incomplete uploads, reads past the end, a ZIP bomb and tampered CRCs refused`);

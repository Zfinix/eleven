import { closeSync, fstatSync, openSync, readSync } from "node:fs";

const END = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_END = 0x06064b50;
const ENTRY = 0x02014b50;
const NO_32 = 0xffffffff;
const TAIL = 22 + 0xffff + 20;

type Directory = { readonly offset: number; readonly length: number };

function readAt(fd: number, position: number, size: number): Buffer {
  const buf = Buffer.alloc(size);
  return buf.subarray(0, readSync(fd, buf, 0, size, position));
}

function zip64Directory(fd: number, tail: Buffer, end: number): Directory | null {
  const locator = end - 20;
  if (locator < 0 || tail.readUInt32LE(locator) !== ZIP64_LOCATOR) return null;
  const record = readAt(fd, Number(tail.readBigUInt64LE(locator + 8)), 56);
  if (record.length < 56 || record.readUInt32LE(0) !== ZIP64_END) return null;
  return { offset: Number(record.readBigUInt64LE(48)), length: Number(record.readBigUInt64LE(40)) };
}

function directory(fd: number, size: number): Directory | null {
  const start = Math.max(0, size - TAIL);
  const tail = readAt(fd, start, size - start);
  for (let at = tail.length - 22; at >= 0; at--) {
    if (tail.readUInt32LE(at) !== END) continue;
    const length = tail.readUInt32LE(at + 12);
    const offset = tail.readUInt32LE(at + 16);
    return offset === NO_32 || length === NO_32 ? zip64Directory(fd, tail, at) : { offset, length };
  }
  return null;
}

/** The entry names in a zip, read from its central directory without unpacking or starting a program. */
export function zipNames(path: string): readonly string[] {
  const fd = openSync(path, "r");
  try {
    const found = directory(fd, fstatSync(fd).size);
    if (!found) return [];
    const table = readAt(fd, found.offset, found.length);
    const names: string[] = [];
    for (let at = 0; at + 46 <= table.length && table.readUInt32LE(at) === ENTRY; ) {
      const name = table.readUInt16LE(at + 28);
      names.push(table.toString("utf8", at + 46, at + 46 + name));
      at += 46 + name + table.readUInt16LE(at + 30) + table.readUInt16LE(at + 32);
    }
    return names;
  } finally {
    closeSync(fd);
  }
}

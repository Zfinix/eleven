import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { zipNames } from "../src/lib/zip";

const APK = join(import.meta.dir, "fixtures", "android", "hello.apk");

test("zip names match unzip's listing, and a file that isn't a zip has none", () => {
  const listed = execFileSync("unzip", ["-Z1", APK], { encoding: "utf8" }).split("\n").filter(Boolean);
  expect(zipNames(APK)).toEqual(listed);
  const notZip = join(mkdtempSync(join(tmpdir(), "eleven-zip-")), "plain.bin");
  writeFileSync(notZip, "not a zip at all");
  expect(zipNames(notZip)).toEqual([]);
});

test("zip names are read from a zip64 directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "eleven-zip64-"));
  const zip = join(dir, "big.zip");
  execFileSync("python3", ["-I", "-c", "import sys, zipfile\nz = zipfile.ZipFile(sys.argv[1], 'w')\nz.writestr('classes.dex', b'dex')\nz.writestr('lib/arm64-v8a/a.so', b'so')\nz.close()\nd = open(sys.argv[1], 'rb').read()\ni = d.rindex(b'PK\\x05\\x06')\ncd_size = int.from_bytes(d[i+12:i+16], 'little')\ncd_off = int.from_bytes(d[i+16:i+20], 'little')\nrec = b'PK\\x06\\x06' + (44).to_bytes(8, 'little') + (45).to_bytes(2, 'little') * 2 + bytes(8) + (2).to_bytes(8, 'little') * 2 + cd_size.to_bytes(8, 'little') + cd_off.to_bytes(8, 'little')\nloc = b'PK\\x06\\x07' + bytes(4) + i.to_bytes(8, 'little') + (1).to_bytes(4, 'little')\nend = d[i:i+12] + b'\\xff' * 8 + d[i+20:]\nopen(sys.argv[1], 'wb').write(d[:i] + rec + loc + end)", zip]);
  expect(zipNames(zip)).toEqual(["classes.dex", "lib/arm64-v8a/a.so"]);
});

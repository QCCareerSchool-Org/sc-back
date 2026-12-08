/* eslint-disable no-bitwise */ // building zip headers and CRCs by hand needs bitwise operations
import { mkdtemp, readFile, rm, stat, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { YauzlUnzipService } from './yauzlUnzipService.js';

type ZipEntry = {
  name: string;
  data?: string;
  /** Unix mode, stored in the high 16 bits of the external attributes */
  mode?: number;
};

const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

const crc32 = (buf: Buffer): number => {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

/** Builds an uncompressed zip by hand, so tests can create archives no normal zip tool would. */
const buildZip = (entries: ZipEntry[]): Buffer => {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data ?? '', 'utf8');
    const crc = crc32(data);
    const mode = entry.mode ?? (entry.name.endsWith('/') ? S_IFDIR | 0o755 : S_IFREG | 0o644);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // flags: UTF-8 names
    local.writeUInt16LE(0, 8); // method: stored
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x21, 12); // date: 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by: Unix
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // extra length
    central.writeUInt16LE(0, 32); // comment length
    central.writeUInt16LE(0, 34); // disk number
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE((mode << 16) >>> 0, 38); // external attributes
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + data.length;
  }

  const centralDirectory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([ ...locals, centralDirectory, end ]);
};

const exists = async (p: string): Promise<boolean> => stat(p).then(() => true, () => false);

describe('YauzlUnzipService', () => {
  let unzipService: YauzlUnzipService;
  let workDir: string;
  let destination: string;
  let zipPath: string;

  beforeEach(async () => {
    unzipService = new YauzlUnzipService();
    workDir = await mkdtemp(path.join(os.tmpdir(), 'unzip-spec-'));
    destination = path.join(workDir, 'dest');
    zipPath = path.join(workDir, 'archive.zip');
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  const writeZip = async (entries: ZipEntry[]): Promise<void> => writeFile(zipPath, buildZip(entries));

  it('should extract files and directories', async () => {
    await writeZip([
      { name: 'index.html', data: '<p>hello</p>' },
      { name: 'images/' },
      { name: 'images/a.txt', data: 'a' },
      { name: 'css/site.css', data: 'body{}' }, // parent directory has no entry of its own
    ]);

    await unzipService.extractFiles(zipPath, destination);

    expect(await readFile(path.join(destination, 'index.html'), 'utf8')).toBe('<p>hello</p>');
    expect(await readFile(path.join(destination, 'images', 'a.txt'), 'utf8')).toBe('a');
    expect(await readFile(path.join(destination, 'css', 'site.css'), 'utf8')).toBe('body{}');
  });

  it('should create the destination if it does not exist', async () => {
    await writeZip([ { name: 'a.txt', data: 'a' } ]);
    const nested = path.join(destination, 'x', 'y');

    await unzipService.extractFiles(zipPath, nested);

    expect(await readFile(path.join(nested, 'a.txt'), 'utf8')).toBe('a');
  });

  it('should reject a symlink followed by a file of the same name (GHSA-7pqw-9j4j-h8q3)', async () => {
    const outside = path.join(workDir, 'pwned.txt');
    await writeZip([
      { name: 'link', data: outside, mode: S_IFLNK | 0o777 },
      { name: 'link', data: 'malicious' },
    ]);

    await expect(unzipService.extractFiles(zipPath, destination)).rejects.toThrow(/symlink/u);
    expect(await exists(outside)).toBe(false);
    expect(await exists(path.join(destination, 'link'))).toBe(false);
  });

  it('should reject a lone symlink entry', async () => {
    await writeZip([ { name: 'link', data: '/etc/passwd', mode: S_IFLNK | 0o777 } ]);

    await expect(unzipService.extractFiles(zipPath, destination)).rejects.toThrow(/symlink/u);
  });

  it('should reject an entry that climbs out of the destination', async () => {
    await writeZip([ { name: '../escaped.txt', data: 'x' } ]);

    await expect(unzipService.extractFiles(zipPath, destination)).rejects.toThrow();
    expect(await exists(path.join(workDir, 'escaped.txt'))).toBe(false);
  });

  it('should reject an absolute entry path', async () => {
    await writeZip([ { name: '/tmp/absolute.txt', data: 'x' } ]);

    await expect(unzipService.extractFiles(zipPath, destination)).rejects.toThrow();
  });

  it('should reject duplicate entry names', async () => {
    await writeZip([
      { name: 'a.txt', data: 'first' },
      { name: 'A.txt', data: 'second' },
    ]);

    await expect(unzipService.extractFiles(zipPath, destination)).rejects.toThrow(/Duplicate/u);
    expect(await readFile(path.join(destination, 'a.txt'), 'utf8')).toBe('first');
  });
});

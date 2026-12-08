import { createWriteStream } from 'fs';
import { mkdir, realpath } from 'fs/promises';
import path from 'path';
import type { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import yauzl from 'yauzl';

import type { IUnzipService } from './index.js';

// Unix file-type bits, stored in the high 16 bits of a zip entry's external attributes
const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;

export class UnsafeZipEntryError extends Error {}

/**
 * Extracts zip archives without letting any entry write outside the destination.
 *
 * Replaces extract-zip, which is vulnerable to GHSA-7pqw-9j4j-h8q3: an archive could
 * plant a symlink pointing outside the destination and then write a file through it.
 * This extractor:
 * - rejects symlinks and any other entry that isn't a plain file or directory
 * - rejects entries whose resolved path is outside the destination (yauzl also rejects
 *   absolute paths and `..` segments in entry names)
 * - rejects duplicate entry names
 * - creates every file with the `wx` flag, so it never overwrites or follows an existing path
 *
 * Extraction stops at the first unsafe entry. Files extracted before that entry are left in place.
 */
export class YauzlUnzipService implements IUnzipService {

  public async extractFiles(zipFile: string, destination: string): Promise<void> {
    await mkdir(destination, { recursive: true });
    const root = await realpath(destination);
    const zip = await openZip(zipFile);
    try {
      const seen = new Set<string>();
      for (let entry = await nextEntry(zip); entry !== null; entry = await nextEntry(zip)) {
        const isDirectory = entry.fileName.endsWith('/');

        const fileType = (entry.externalFileAttributes >>> 16) & S_IFMT; // eslint-disable-line no-bitwise
        if (fileType !== 0 && fileType !== (isDirectory ? S_IFDIR : S_IFREG)) {
          throw new UnsafeZipEntryError(`Unsupported entry type (symlink or special file): ${entry.fileName}`);
        }

        const target = path.resolve(root, entry.fileName);
        const relative = path.relative(root, target);
        if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
          throw new UnsafeZipEntryError(`Entry is outside the destination: ${entry.fileName}`);
        }

        // lower-cased because Windows and macOS file systems are case-insensitive
        const key = relative.toLowerCase();
        if (seen.has(key)) {
          throw new UnsafeZipEntryError(`Duplicate entry: ${entry.fileName}`);
        }
        seen.add(key);

        if (isDirectory) {
          await mkdir(target, { recursive: true });
        } else {
          await mkdir(path.dirname(target), { recursive: true });
          const readStream = await openReadStream(zip, entry);
          await pipeline(readStream, createWriteStream(target, { flags: 'wx' }));
        }
      }
    } finally {
      zip.close();
    }
  }
}

const openZip = async (zipFile: string): Promise<yauzl.ZipFile> => new Promise((resolve, reject) => {
  yauzl.open(zipFile, { lazyEntries: true, autoClose: false }, (err, zip) => {
    if (err) {
      reject(err);
    } else {
      resolve(zip);
    }
  });
});

/** Reads the next entry, resolving with null when there are no more. */
const nextEntry = async (zip: yauzl.ZipFile): Promise<yauzl.Entry | null> => new Promise((resolve, reject) => {
  const cleanup = (): void => {
    zip.removeListener('entry', onEntry);
    zip.removeListener('end', onEnd);
    zip.removeListener('error', onError);
  };
  const onEntry = (entry: yauzl.Entry): void => {
    cleanup();
    resolve(entry);
  };
  const onEnd = (): void => {
    cleanup();
    resolve(null);
  };
  const onError = (err: Error): void => {
    cleanup();
    reject(err);
  };
  zip.on('entry', onEntry);
  zip.on('end', onEnd);
  zip.on('error', onError);
  zip.readEntry();
});

const openReadStream = async (zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Readable> => new Promise((resolve, reject) => {
  zip.openReadStream(entry, (err, stream) => {
    if (err) {
      reject(err);
    } else {
      resolve(stream);
    }
  });
});

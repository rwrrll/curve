import crypto from 'node:crypto';
import fs from 'node:fs';

const MH_MAGIC_64 = 0xfeedfacf;
const MH_CIGAM_64 = 0xcffaedfe;
const MH_MAGIC = 0xfeedface;
const MH_CIGAM = 0xcefaedfe;
const FAT_MAGIC = 0xcafebabe;
const FAT_CIGAM = 0xbebafeca;
const FAT_MAGIC_64 = 0xcafebabf;
const FAT_CIGAM_64 = 0xbfbafeca;
const LC_UUID = 0x1b;
const LC_UUID_SIZE = 24;

/**
 * Derives a deterministic RFC 4122 v5-shaped 16-byte UUID from an application
 * seed string (e.g. "com.groovelogic.curve" or "com.groovelogic.curve.helper").
 * Keeps the UUID unique to Curve (avoiding stock Electron LC_UUID collisions
 * in macOS Sequoia+ Local Network privacy, Apple TN3179) while staying stable
 * across Curve releases so macOS preserves granted permissions on update.
 */
export function deriveDeterministicUuidBytes(seed) {
  const digest = crypto
    .createHash('sha256')
    .update('curve-macho-lc-uuid-v1\0')
    .update(String(seed))
    .digest();
  const uuid = Buffer.from(digest.subarray(0, 16));
  uuid[6] = (uuid[6] & 0x0f) | 0x50;
  uuid[8] = (uuid[8] & 0x3f) | 0x80;
  return uuid;
}

export function formatUuidBytes(bytes) {
  if (bytes.length !== 16) {
    throw new Error(`Expected 16 UUID bytes, got ${bytes.length}`);
  }
  const hex = Buffer.from(bytes).toString('hex').toUpperCase();
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

function patchMachOSliceUuid(buf, sliceOffset, sliceSize, uuid) {
  if (sliceOffset < 0 || sliceOffset + 28 > buf.length || sliceOffset + sliceSize > buf.length) {
    return false;
  }
  const magicLE = buf.readUInt32LE(sliceOffset);
  let littleEndian = true;
  let headerSize = 0;

  if (magicLE === MH_MAGIC_64) {
    littleEndian = true;
    headerSize = 32;
  } else if (magicLE === MH_CIGAM_64) {
    littleEndian = false;
    headerSize = 32;
  } else if (magicLE === MH_MAGIC) {
    littleEndian = true;
    headerSize = 28;
  } else if (magicLE === MH_CIGAM) {
    littleEndian = false;
    headerSize = 28;
  } else {
    return false;
  }

  const readU32 = (off) => (littleEndian ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
  const ncmds = readU32(sliceOffset + 16);
  const sizeofcmds = readU32(sliceOffset + 20);
  const cmdsStart = sliceOffset + headerSize;
  const cmdsEnd = Math.min(sliceOffset + sliceSize, cmdsStart + sizeofcmds);

  let offset = cmdsStart;
  for (let i = 0; i < ncmds && offset + 8 <= cmdsEnd; i += 1) {
    const cmd = readU32(offset);
    const cmdsize = readU32(offset + 4);
    if (cmdsize < 8 || offset + cmdsize > cmdsEnd) {
      break;
    }
    if (cmd === LC_UUID && cmdsize === LC_UUID_SIZE) {
      uuid.copy(buf, offset + 8, 0, 16);
      return true;
    }
    offset += cmdsize;
  }

  return false;
}

/**
 * Patches the LC_UUID load command(s) in a Mach-O buffer (thin or universal/fat)
 * in place and returns the number of slices updated and the formatted UUID.
 */
export function patchMachOBufferUuid(buf, seed) {
  const uuidBytes = deriveDeterministicUuidBytes(seed);
  if (buf.length < 28) {
    throw new Error('Buffer too small to be a Mach-O binary');
  }

  const magicBE = buf.readUInt32BE(0);
  let patchedSlices = 0;

  if (magicBE === FAT_MAGIC || magicBE === FAT_CIGAM) {
    const nfatArch = buf.readUInt32BE(4);
    for (let i = 0; i < nfatArch; i += 1) {
      const archOff = 8 + i * 20;
      if (archOff + 20 > buf.length) break;
      const offset = buf.readUInt32BE(archOff + 8);
      const size = buf.readUInt32BE(archOff + 12);
      if (patchMachOSliceUuid(buf, offset, size, uuidBytes)) {
        patchedSlices += 1;
      }
    }
  } else if (magicBE === FAT_MAGIC_64 || magicBE === FAT_CIGAM_64) {
    const nfatArch = buf.readUInt32BE(4);
    for (let i = 0; i < nfatArch; i += 1) {
      const archOff = 8 + i * 32;
      if (archOff + 32 > buf.length) break;
      const offset = Number(buf.readBigUInt64BE(archOff + 8));
      const size = Number(buf.readBigUInt64BE(archOff + 16));
      if (patchMachOSliceUuid(buf, offset, size, uuidBytes)) {
        patchedSlices += 1;
      }
    }
  } else if (patchMachOSliceUuid(buf, 0, buf.length, uuidBytes)) {
    patchedSlices = 1;
  }

  if (patchedSlices === 0) {
    throw new Error('No LC_UUID load command found in Mach-O binary');
  }

  return {
    patchedSlices,
    uuid: formatUuidBytes(uuidBytes),
  };
}

export function patchMachOFileUuid(filePath, seed) {
  const buf = fs.readFileSync(filePath);
  const result = patchMachOBufferUuid(buf, seed);
  fs.writeFileSync(filePath, buf);
  return result;
}

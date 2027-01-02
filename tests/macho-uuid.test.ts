import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  deriveDeterministicUuidBytes,
  formatUuidBytes,
  patchMachOBufferUuid,
} from '../scripts/macho-uuid.mjs';

function buildMinimalMachO64(initialUuidHex: string): Buffer {
  // 32-byte Mach-O 64-bit header + 16-byte dummy cmd + 24-byte LC_UUID
  const buf = Buffer.alloc(32 + 16 + 24);
  buf.writeUInt32LE(0xfeedfacf, 0); // MH_MAGIC_64
  buf.writeUInt32LE(0x0100000c, 4); // CPU_TYPE_ARM64
  buf.writeUInt32LE(0, 8);
  buf.writeUInt32LE(2, 12); // MH_EXECUTE
  buf.writeUInt32LE(2, 16); // ncmds = 2
  buf.writeUInt32LE(16 + 24, 20); // sizeofcmds

  // Command 0: dummy LC_SEGMENT_64 placeholder (cmd=0x19, size=16)
  buf.writeUInt32LE(0x19, 32);
  buf.writeUInt32LE(16, 36);

  // Command 1: LC_UUID (cmd=0x1b, size=24)
  buf.writeUInt32LE(0x1b, 48);
  buf.writeUInt32LE(24, 52);
  Buffer.from(initialUuidHex, 'hex').copy(buf, 56);
  return buf;
}

describe('macho-uuid', () => {
  it('derives stable, distinct RFC 4122 v5 UUIDs per seed', () => {
    const a1 = formatUuidBytes(deriveDeterministicUuidBytes('com.groovelogic.curve'));
    const a2 = formatUuidBytes(deriveDeterministicUuidBytes('com.groovelogic.curve'));
    const b = formatUuidBytes(deriveDeterministicUuidBytes('com.groovelogic.curve.helper'));

    assert.equal(a1, a2);
    assert.notEqual(a1, b);
    assert.match(a1, /^[0-9A-F]{8}-[0-9A-F]{4}-5[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/);
  });

  it('patches LC_UUID in thin 64-bit Mach-O without touching surrounding bytes', () => {
    const buf = buildMinimalMachO64('4c4c44ea55553144a18bfb95772bc9d4');
    const beforeHeader = Buffer.from(buf.subarray(0, 56));

    const res = patchMachOBufferUuid(buf, 'com.groovelogic.curve');
    assert.equal(res.patchedSlices, 1);
    assert.deepEqual(buf.subarray(0, 56), beforeHeader);
    assert.equal(formatUuidBytes(buf.subarray(56, 72)), res.uuid);
    assert.notEqual(res.uuid, '4C4C44EA-5555-3144-A18B-FB95772BC9D4');
  });

  it('patches all slices in a universal (fat) Mach-O binary', () => {
    const slice1 = buildMinimalMachO64('11111111111111111111111111111111');
    const slice2 = buildMinimalMachO64('22222222222222222222222222222222');
    const fatHeaderSize = 8 + 2 * 20;
    const fat = Buffer.alloc(fatHeaderSize + slice1.length + slice2.length);
    fat.writeUInt32BE(0xcafebabe, 0); // FAT_MAGIC
    fat.writeUInt32BE(2, 4); // nfat_arch = 2

    const off1 = fatHeaderSize;
    const off2 = fatHeaderSize + slice1.length;
    fat.writeUInt32BE(off1, 8 + 8);
    fat.writeUInt32BE(slice1.length, 8 + 12);
    fat.writeUInt32BE(off2, 28 + 8);
    fat.writeUInt32BE(slice2.length, 28 + 12);
    slice1.copy(fat, off1);
    slice2.copy(fat, off2);

    const res = patchMachOBufferUuid(fat, 'com.groovelogic.curve');
    assert.equal(res.patchedSlices, 2);
    assert.equal(formatUuidBytes(fat.subarray(off1 + 56, off1 + 72)), res.uuid);
    assert.equal(formatUuidBytes(fat.subarray(off2 + 56, off2 + 72)), res.uuid);
  });

  it('throws on non-Mach-O buffers', () => {
    assert.throws(() => patchMachOBufferUuid(Buffer.from('not a binary at all!'), 'seed'));
  });
});

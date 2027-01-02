export function deriveDeterministicUuidBytes(seed: string): Buffer;
export function formatUuidBytes(bytes: Uint8Array): string;
export function patchMachOBufferUuid(
  buf: Buffer,
  seed: string,
): { patchedSlices: number; uuid: string };
export function patchMachOFileUuid(
  filePath: string,
  seed: string,
): { patchedSlices: number; uuid: string };

import type {
  NgenStorageLocation,
  NgenUploadMode,
} from "../types/ngen";

function encodeLines(lines: Array<string | number>): string {
  return `${lines.join("\r\n")}\r\n`;
}

export function buildSimpleCommand(command: string): string {
  return encodeLines([command]);
}

export function buildStorageCommand(location: NgenStorageLocation): string {
  return encodeLines(["S", location]);
}

export function buildDeleteFileCommand(folder: string | number, filename: string): string {
  return encodeLines(["d", folder, filename]);
}

export function buildSendFileCommand(folder: string | number, filename: string): string {
  return encodeLines(["F", folder, filename]);
}

export function buildReceiveFileCommand(): string {
  return encodeLines(["R"]);
}

export function buildUploadPayload(
  fileMode: NgenUploadMode,
  filename: string,
  fileBytes: Uint8Array,
): Uint8Array {
  const encoder = new TextEncoder();
  const filenameBytes = encoder.encode(filename);
  const endMarkerBytes = encoder.encode("--END--");

  const payload = new Uint8Array(
    1 + 1 + filenameBytes.length + 4 + fileBytes.length + endMarkerBytes.length,
  );

  let offset = 0;

  payload[offset++] = fileMode;
  payload[offset++] = filenameBytes.length;
  payload.set(filenameBytes, offset);
  offset += filenameBytes.length;

  const view = new DataView(payload.buffer);
  view.setUint32(offset, fileBytes.length, true);
  offset += 4;

  payload.set(fileBytes, offset);
  offset += fileBytes.length;

  payload.set(endMarkerBytes, offset);

  return payload;
}

export function normalizeUploadFilename(name: string, preserveExtension = true): string {
  const trimmed = name.trim();
  if (!trimmed) {
    return trimmed;
  }

  if (preserveExtension) {
    return trimmed;
  }

  const extensionIndex = trimmed.lastIndexOf(".");
  if (extensionIndex <= 0) {
    return trimmed;
  }

  return trimmed.slice(0, extensionIndex);
}

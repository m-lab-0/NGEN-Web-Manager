import type {
  NgenDeviceInfo,
  NgenDownloadedFile,
  NgenParsedFileList,
  NgenTrackInfo,
} from "../types/ngen";
import { NGEN_RESPONSE_TOKENS } from "./ngen-tokens";

const LEGACY_FOLDER_NAMES = [
  "Projects",
  "MIDI Files",
  "DrumGen Templates",
  "NSL Scripts",
];

function readLineValue(raw: string, label: string): string | undefined {
  const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = raw.match(new RegExp(`${escapedLabel}\\s*(.+)`));
  return match?.[1]?.trim();
}

function readNumberValue(raw: string, label: string): number | undefined {
  const value = readLineValue(raw, label);
  if (!value) {
    return undefined;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? undefined : parsed;
}

export function parseDeviceInfo(raw: string): NgenDeviceInfo {
  return {
    firmwareVersion: readLineValue(raw, "Firmware Version:"),
    storageMethod: readLineValue(raw, NGEN_RESPONSE_TOKENS.storageMethod),
    projects: readNumberValue(raw, "Projects:"),
    midiFiles: readNumberValue(raw, NGEN_RESPONSE_TOKENS.midiFiles),
    drumGenTemplates: readNumberValue(raw, NGEN_RESPONSE_TOKENS.drumGenTemplates),
    nslScripts: readNumberValue(raw, NGEN_RESPONSE_TOKENS.nslScripts),
    memoryUsed: readLineValue(raw, "Memory Used:"),
    cpuFrequency: readLineValue(raw, "CPU Frequency:"),
    raw,
  };
}

export function parseTrackInfo(raw: string): NgenTrackInfo {
  return {
    midiIn: readLineValue(raw, "> MIDI In:"),
    midiOut: readLineValue(raw, "> MIDI Out:"),
    raw,
  };
}

export function parseScalarResponse(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  return lines.at(-1) ?? "";
}

export function parseFileListResponse(raw: string): NgenParsedFileList {
  const folders = new Map<string, { folderIndex?: number; files: string[] }>();
  let currentFolder: string | null = null;
  let currentFolderIndex: number | undefined;

  for (const sourceLine of raw.split(/\r?\n/)) {
    const line = sourceLine.trim();
    if (!line) {
      continue;
    }

    if (
      line === NGEN_RESPONSE_TOKENS.filesAvailable ||
      line === NGEN_RESPONSE_TOKENS.fileInfo ||
      line === NGEN_RESPONSE_TOKENS.fileTxStart ||
      line === NGEN_RESPONSE_TOKENS.fileTxEnd
    ) {
      continue;
    }

    const legacyFolderMatch = line.match(/^FOLDER\s+(\d+)$/);
    if (legacyFolderMatch) {
      currentFolderIndex = Number.parseInt(legacyFolderMatch[1], 10);
      currentFolder = LEGACY_FOLDER_NAMES[currentFolderIndex] ?? `Folder ${currentFolderIndex}`;

      if (!folders.has(currentFolder)) {
        folders.set(currentFolder, {
          folderIndex: currentFolderIndex,
          files: [],
        });
      }

      continue;
    }

    if (line.startsWith("FILES ")) {
      continue;
    }

    if (line.endsWith(":")) {
      currentFolder = line.slice(0, -1).trim();
      currentFolderIndex = LEGACY_FOLDER_NAMES.indexOf(currentFolder);
      if (!folders.has(currentFolder)) {
        folders.set(currentFolder, {
          folderIndex: currentFolderIndex >= 0 ? currentFolderIndex : undefined,
          files: [],
        });
      }
      continue;
    }

    if (!currentFolder) {
      continue;
    }

    const legacyFileMatch = line.match(/^\d+\s+(.+)$/);
    const filename = legacyFileMatch?.[1]?.trim() ?? line;

    folders.get(currentFolder)?.files.push(filename);
  }

  return {
    folders: Array.from(folders.entries()).map(([folder, entry]) => ({
      folder,
      folderIndex: entry.folderIndex,
      files: entry.files,
    })),
    raw,
  };
}

export function parseDownloadedFileResponse(raw: string): NgenDownloadedFile {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const startIndex = lines.indexOf(NGEN_RESPONSE_TOKENS.fileTxStart);
  const endIndex = lines.indexOf(NGEN_RESPONSE_TOKENS.fileTxEnd);
  const bodyStartIndex = lines.indexOf("-START BODY-");
  const bodyEndIndex = lines.indexOf("-END BODY-");

  if (
    startIndex === -1 ||
    endIndex === -1 ||
    bodyStartIndex === -1 ||
    bodyEndIndex === -1 ||
    bodyStartIndex <= startIndex + 1
  ) {
    throw new Error("Incomplete file transfer response");
  }

  const filename = lines[startIndex + 1] ?? "";
  const size = Number.parseInt(lines[bodyStartIndex - 1] ?? "", 10);
  const bytes = lines
    .slice(bodyStartIndex + 1, bodyEndIndex)
    .map((value) => Number.parseInt(value, 10));

  if (!filename || Number.isNaN(size)) {
    throw new Error("Invalid file transfer metadata");
  }

  if (bytes.some((value) => Number.isNaN(value))) {
    throw new Error("Invalid byte sequence in file transfer");
  }

  return {
    filename,
    size,
    bytes: new Uint8Array(bytes),
    raw,
  };
}

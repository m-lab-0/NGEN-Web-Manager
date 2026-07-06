export type NgenStorageLocation = 0 | 1;

export type NgenFileFolder = 0 | 1 | 2 | 3;

export type NgenUploadMode = 1 | 2 | 3 | 4 | 5;

export interface NgenProjectData {
  title: string;
  subtitle: string;
  description: string;
  image: string;
  file_mode: NgenFileFolder;
}

export interface NgenFolderData {
  folder: string;
  files: string[];
}

export interface NgenDeviceInfo {
  firmwareVersion?: string;
  storageMethod?: string;
  projects?: number;
  midiFiles?: number;
  drumGenTemplates?: number;
  nslScripts?: number;
  memoryUsed?: string;
  cpuFrequency?: string;
  raw: string;
}

export interface NgenTrackInfo {
  midiIn?: string;
  midiOut?: string;
  raw: string;
}

export interface NgenFileInfo {
  folder: string;
  folderIndex?: number;
  files: string[];
}

export interface NgenParsedFileList {
  folders: NgenFileInfo[];
  raw: string;
}

export interface NgenDownloadedFile {
  filename: string;
  size: number;
  bytes: Uint8Array;
  raw: string;
}

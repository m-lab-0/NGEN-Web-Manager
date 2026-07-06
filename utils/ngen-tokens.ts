export const NGEN_COMMANDS = {
  deleteFile: "d",
  getFileList: "f",
  sendFile: "F",
  help: "h",
  getDeviceInfo: "i",
  getMemoryUsage: "m",
  getProjectInfo: "p",
  receiveFile: "R",
  getStorage: "s",
  setStorage: "S",
  getTrackInfo: "t",
  getVersion: "v",
} as const;

export const NGEN_RESPONSE_TOKENS = {
  fileInfo: "NGEN_FILE_INFO",
  fileTxStart: "NGEN_FILE_TX_START",
  fileTxEnd: "NGEN_FILE_TX_END",
  filesAvailable: "FILES AVAILABLE",
  fileCopied: "FILE COPIED",
  midiFileReceived: "MIDIFILE RCVD",
  deviceInfo: "- DEVICE INFO",
  trackInfo: "- SELECTED TRACK INFO -",
  storageMethod: "Storage Method:",
  midiFiles: "MIDI Files:",
  drumGenTemplates: "DrumGen Templates:",
  nslScripts: "NSL Scripts:",
  invalidDrumGenTemplate: "Invalid DrumGen template",
} as const;

export const NGEN_STORAGE = {
  internal: 0,
  microSd: 1,
} as const;

export const NGEN_FILE_FOLDERS = {
  projects: 0,
  midi: 1,
  drumGen: 2,
  nsl: 3,
} as const;

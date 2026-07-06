<script setup lang="ts">
import { reactive, ref, watch } from "vue";
import Button from "primevue/button";
import Tree from "primevue/tree";
import Divider from "primevue/divider";
import SelectButton from "primevue/selectbutton";
import Dialog from "primevue/dialog";
import ScrollPanel from "primevue/scrollpanel";
import { useToast } from "primevue/usetoast";
import ProgressSpinner from "primevue/progressspinner";
import ProgressBar from "primevue/progressbar";
import "primeicons/primeicons.css";
import type {
  NgenStorageLocation,
  NgenUploadMode,
} from "./types/ngen";
import {
  parseDeviceInfo,
  parseDownloadedFileResponse,
  parseFileListResponse,
  parseScalarResponse,
  parseTrackInfo,
} from "./utils/ngen-parsers";
import {
  buildDeleteFileCommand,
  buildReceiveFileCommand,
  buildSendFileCommand,
  buildSimpleCommand,
  buildStorageCommand,
  buildUploadPayload,
  normalizeUploadFilename,
} from "./utils/ngen-protocol";
import {
  NGEN_COMMANDS,
  NGEN_FILE_FOLDERS,
  NGEN_RESPONSE_TOKENS,
} from "./utils/ngen-tokens";

useHead({
  title: "NGEN Web Manager",
  meta: [
    {
      name: "description",
      content:
        "Web manager tool for the Spektro Audio NGEN - Algorithmic MIDI Workstation",
    },
  ],
  link: [{ rel: "icon", type: "image/x-icon", href: "/favicon.ico" }],
});

useSeoMeta({
  title: "NGEN Web Manager",
  ogTitle: "NGEN Web Manager",
  description:
    "Web manager tool for the Spektro Audio NGEN - Algorithmic MIDI Workstation",
  ogDescription:
    "Web manager tool for the Spektro Audio NGEN - Algorithmic MIDI Workstation",
  ogImage: "/img/ManagerScreenshot.png",
});

const toast = useToast();

const minFirmwareVersion = 1.4;
const maxFileSize = 50000;
const isWebSerialSupported =
  typeof navigator !== "undefined" && "serial" in navigator;
const appVersion = 0.1;
const storageOptions = [
  { name: "Internal Memory", value: 0 },
  { name: "microSD", value: 1 },
];
const availableViews = [
  { name: "Browser", value: 0 },
  { name: "Example Projects", value: 1 },
];

type FileTreeFolder = {
  folderName: string;
  folderNum: number;
  files: string[];
};

type TreeNode = {
  label: string;
  key: string;
  icon?: string;
  children?: TreeNode[];
};

type CheckedState = Record<string, { checked?: boolean }>;

type SerialPortLike = {
  open: (options: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
};

type SerialNavigator = Navigator & {
  serial?: {
    requestPort: () => Promise<SerialPortLike>;
  };
};

const folderNames = [
  "Projects",
  "MIDI Files",
  "DrumGen Templates",
  "NSL Scripts",
];
const checked = ref<CheckedState>({});
const items = ref<TreeNode[]>([]);
let activeSerialReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
const state = reactive({
  isConnected: false,
  receivedMessages: [] as string[],
  port: null as SerialPortLike | null,
  files: [] as FileTreeFolder[],
  firmwareVersion: "",
  storageLocation: 0 as NgenStorageLocation,
  compatibleFirmware: true,
  busy: false,
  waiting: false,
  receivingFile: false,
  saveDialog: false,
  deleteDialog: false,
  infoSpinner: false,
  memoryInfo: "",
  projectData: {} as {
    name: string;
    description: string;
    data: number[];
  },
  view: 0,
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const serialNavigator = navigator as SerialNavigator;

const getReceivedBuffer = () => state.receivedMessages.join("");

const consumeReceivedBuffer = () => {
  const raw = getReceivedBuffer();
  clearReceivedBuffer();
  return raw;
};

const applyParsedFiles = (raw: string) => {
  const parsed = parseFileListResponse(raw);
  state.files = parsed.folders.map((folder, index) => ({
    folderName: folder.folder,
    folderNum: folder.folderIndex ?? index,
    files: folder.files,
  }));
  return parsed;
};

const findFolderFiles = (folderIndex: number) => {
  return (
    state.files.find(
      (folder) =>
        folder.folderNum === folderIndex ||
        folder.folderName === folderNames[folderIndex],
    )?.files ?? []
  );
};

const waitForStableResponse = async ({
  requiredToken,
  timeoutMs = 2000,
  quietMs = 150,
  minimumLength = 1,
}: {
  requiredToken?: string;
  timeoutMs?: number;
  quietMs?: number;
  minimumLength?: number;
}) => {
  const startedAt = Date.now();
  let lastBuffer = getReceivedBuffer();
  let lastChangeAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const currentBuffer = getReceivedBuffer();

    if (currentBuffer !== lastBuffer) {
      lastBuffer = currentBuffer;
      lastChangeAt = Date.now();
    }

    const hasRequiredToken = requiredToken
      ? currentBuffer.includes(requiredToken)
      : currentBuffer.trim().length >= minimumLength;
    const hasStabilized = Date.now() - lastChangeAt >= quietMs;

    if (hasRequiredToken && hasStabilized) {
      return currentBuffer;
    }

    await sleep(50);
  }

  throw new Error(
    requiredToken
      ? `Timeout waiting for token: ${requiredToken}`
      : "Timeout waiting for serial response",
  );
};

const waitForUploadConfirmation = async ({
  timeoutMs = 6000,
}: {
  timeoutMs?: number;
} = {}) => {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const currentBuffer = getReceivedBuffer();

    if (currentBuffer.includes(NGEN_RESPONSE_TOKENS.invalidDrumGenTemplate)) {
      throw new Error(NGEN_RESPONSE_TOKENS.invalidDrumGenTemplate);
    }

    if (
      currentBuffer.includes(NGEN_RESPONSE_TOKENS.fileCopied) ||
      currentBuffer.includes(NGEN_RESPONSE_TOKENS.midiFileReceived)
    ) {
      return currentBuffer;
    }

    await sleep(50);
  }

  throw new Error("Timeout waiting for upload confirmation");
};

const verifyUploadedFile = async (
  folderIndex: number,
  filename: string,
  attempts = 2,
) => {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await sleep(350);
    await requestFiles();

    if (findFolderFiles(folderIndex).includes(filename)) {
      return true;
    }
  }

  return false;
};

/// Connect to serial port via web serial
const connect = async () => {
  try {
    if (!serialNavigator.serial) {
      throw new Error("Web Serial API is not available");
    }

    const portRequest = serialNavigator.serial.requestPort();
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error("Port selection timeout")), 10000),
    );

    state.port = (await Promise.race([
      portRequest,
      timeoutPromise,
    ])) as SerialPortLike;

    // Add connection timeout
    await Promise.race([
      state.port.open({ baudRate: 9600 }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Connection timeout")), 5000),
      ),
    ]);
    state.isConnected = true;
    state.waiting = true;
    console.log("Requesting initial files...");
    readData();
    console.log("Requesting NGEN version...");
    await getVersion();
    if (state.compatibleFirmware) {
      try {
        await requestFiles();
      } catch (error) {
        console.warn("Initial file list request failed:", error);
        state.waiting = false;
        toast.add({
          summary: "Connected, but file list did not load. Try Refresh.",
          life: 4000,
          severity: "warn",
        });
      }

      try {
        await getValue(NGEN_COMMANDS.getStorage).then((value) => {
          state.storageLocation = Number.parseInt(
            value,
            10,
          ) as NgenStorageLocation;
        });
        console.log("Storage location: " + state.storageLocation);
      } catch (error) {
        console.warn("Storage location request failed:", error);
      }

      try {
        await sendCommand(NGEN_COMMANDS.getDeviceInfo);
      } catch (error) {
        console.warn("Device info request failed:", error);
        state.infoSpinner = false;
      }
    }
  } catch (error) {
    if ((error as any)?.name === "NotFoundError") {
      toast.add({
        summary: "Connection cancelled",
        life: 2000,
        severity: "info",
      });
      state.isConnected = false;
      return;
    }
    console.error("Error connecting:", error);
    state.isConnected = false;
  }
};

// Disconnect from serial port
const disconnect = async () => {
  // Cancel if not connected
  if (!state.port || !state.isConnected) return;
  state.busy = true;
  state.isConnected = false;
  try {
    // Cancel any ongoing reads with timeout to avoid hanging
    if (activeSerialReader) {
      const reader = activeSerialReader;
      activeSerialReader = null;
      const cancelPromise = reader.cancel();
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Reader cancel timeout")), 2000),
      );
      try {
        await Promise.race([cancelPromise, timeoutPromise]);
      } finally {
        reader.releaseLock();
      }
    }

    // Close the port with timeout to avoid hanging
    const closePromise = state.port.close();
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error("Port close timeout")), 3000),
    );
    try {
      await Promise.race([closePromise, timeoutPromise]);
    } catch (error) {
      // Port close failed, but continue cleanup
      console.warn("Port close attempted but may have issues:", error);
    }

    state.port = null;

    toast.add({
      summary: "Disconnected successfully",
      severity: "info",
      life: 2000,
    });
  } catch (error) {
    console.error("Error during disconnect:", error);
    // Force cleanup even if error occurs
    state.port = null;
  } finally {
    state.busy = false;
  }
};

// Returns if any files are selected on the tree component
const hasFileSelected = () => {
  return Object.keys(checked.value).length > 0;
};

// Returns a dictionary containing the folder name and files selected
const selectedFiles = () => {
  const files: Record<string, string[]> = {};
  for (let key in checked.value) {
    if (checked.value[key]?.checked === true && key.includes("_")) {
      const file_info = key.split("_");
      const folder = Number.parseInt(file_info[0], 10);
      const file = Number.parseInt(file_info[1], 10);
      const foldername = items.value[folder]?.label.replace(/\(\d+\)/g, "") ?? "";
      const filename = items.value[folder]?.children?.[file]?.label ?? "";

      if (!foldername || !filename) {
        continue;
      }

      if (foldername in files) {
        files[foldername].push(filename);
      } else {
        files[foldername] = [filename];
      }
    }
  }
  return files;
};

// Clears the buffer for received messages via serial
const clearReceivedBuffer = () => {
  state.receivedMessages = [] as string[];
};

// Read data from serial port
const readData = async () => {
  if (!state.port || !state.port.readable) return;
  const decoder = new TextDecoder();
  const reader = state.port.readable.getReader();
  activeSerialReader = reader;
  try {
    while (state.port?.readable && state.isConnected) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        const text = decoder.decode(value);
        state.receivedMessages.push(text);
      }
    }
  } catch (error) {
    console.error("Error receiving data from serial port.");
  } finally {
    console.log("Releasing serial port lock");
    if (activeSerialReader === reader) {
      activeSerialReader = null;
    }
    reader.releaseLock();
  }
};

// Change NGEN's storage location
const setStorageLocation = async (location: NgenStorageLocation) => {
  checked.value = {};
  state.storageLocation = location;
  clearReceivedBuffer();
  await sendMessage(buildStorageCommand(location));
  await sleep(150);
  await requestFiles();
};

/*

Upload file to NGEN via serial

file_mode:
1 - Project
2 - MIDI File
3 - DrumGen Template
4 - NSL Script
5 - Project (Load to Memory)

*/
const uploadFile = (file_mode: NgenUploadMode) => {
  if (state.busy) {
    toast.add({
      summary: "Serial port is busy",
      life: 5000,
      severity: "error",
    });

    return;
  }

  console.log("Upload mode:", file_mode);
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".hex,.mid";

  fileInput.onchange = async (event) => {
    const target = event.target as HTMLInputElement | null;
    const file = target?.files?.[0];

    if (file) {
      const originalFilename = file.name;
      const extension = originalFilename.split(".").pop()?.toLowerCase();

      if (extension !== "hex" && extension !== "mid") {
        toast.add({
          summary: "Error: Invalid file type",
          life: 2000,
          severity: "error",
        });
        state.busy = false;
        return;
      }

      try {
        const content = await file.arrayBuffer();
        state.saveDialog = false;

        const filename = normalizeUploadFilename(
          originalFilename,
          file_mode !== NGEN_FILE_FOLDERS.midi + 1,
        );
        const fileSize = content.byteLength;

        console.log("File size (bytes):", fileSize);
        if (filename.length === 0) {
          toast.add({
            summary: "Error: Invalid file name",
            life: 5000,
            severity: "error",
          });
          state.busy = false;
          return;
        }

        if (fileSize > maxFileSize) {
          toast.add({
            summary: "Error: File too large (>50kb)",
            life: 5000,
            severity: "error",
          });
          state.busy = false;
          return;
        }

        const payload = buildUploadPayload(
          file_mode,
          filename,
          new Uint8Array(content),
        );

        clearReceivedBuffer();
        await sendMessage(buildReceiveFileCommand());
        await sleep(200);
        await sendData(payload);
        const targetFolderIndex = file_mode - 1;
        const targetFolderName = folderNames[targetFolderIndex];
        const shouldVerifyListing =
          targetFolderIndex >= 0 && targetFolderIndex < folderNames.length;
        let uploadConfirmed = false;

        try {
          const uploadResponse = await waitForUploadConfirmation();
          uploadConfirmed =
            uploadResponse.includes(NGEN_RESPONSE_TOKENS.fileCopied) ||
            uploadResponse.includes(NGEN_RESPONSE_TOKENS.midiFileReceived);
        } catch (error) {
          const isTimeout =
            error instanceof Error &&
            error.message === "Timeout waiting for upload confirmation";

          if (isTimeout && shouldVerifyListing) {
            const isListedAfterRefresh = await verifyUploadedFile(
              targetFolderIndex,
              filename,
            );

            if (isListedAfterRefresh) {
              toast.add({
                summary:
                  "File is listed after refresh, but firmware did not send upload confirmation",
                life: 5000,
                severity: "warn",
              });
              state.busy = false;
              return;
            }

            if (state.storageLocation === 1) {
              toast.add({
                summary:
                  "No upload confirmation received, and the file is not listed on microSD after refresh",
                life: 6000,
                severity: "error",
              });
              state.busy = false;
              return;
            }
          }

          throw error;
        }

        if (
          uploadConfirmed &&
          state.storageLocation === 1 &&
          shouldVerifyListing
        ) {
          const isListedAfterRefresh = await verifyUploadedFile(
            targetFolderIndex,
            filename,
          );

          if (!isListedAfterRefresh) {
            toast.add({
              summary:
                "Upload confirmed, but the file is not listed on microSD after refresh",
              life: 5000,
              severity: "warn",
            });
            state.busy = false;
            return;
          }
        }

        toast.add({
          summary: "File uploaded to " + targetFolderName + ": " + filename,
          life: 5000,
          severity: "success",
        });
        state.busy = false;
      } catch (error) {
        console.error("Error:", error);
        toast.add({
          summary: "Error: " + String(error),
          life: 5000,
          severity: "danger",
        });
        state.busy = false;
      }
    }
  };

  fileInput.click(); // Open file picker
};

// Send an example project to NGEN via serial (loads directly into memory)
const sendProject = async () => {
  if (!state.isConnected) {
    toast.add({
      summary: "Please connect to NGEN",
      life: 5000,
      severity: "error",
    });
  } else if (state.busy) {
    toast.add({
      summary: "Serial port is busy",
      life: 5000,
      severity: "error",
    });

    return;
  } else {
    const filename = state.projectData.name;
    const fileSize = state.projectData.data.length;

    console.log("File size (bytes):", fileSize);

    const payload = buildUploadPayload(
      5,
      filename,
      new Uint8Array(state.projectData.data),
    );

    try {
      clearReceivedBuffer();
      await sendMessage(buildReceiveFileCommand());
      await sleep(200);
      await sendData(payload);
      toast.add({
        summary: "Loaded project into memory: " + filename,
        life: 5000,
        severity: "success",
      });
    } catch (error) {
      console.error("Error:", error);
      toast.add({
        summary: "Error: " + String(error),
        life: 5000,
        severity: "danger",
      });
    }
  }
};

// Request NGEN firmware version
const getVersion = async () => {
  console.log("Checking firmware version");
  clearReceivedBuffer();
  await sendMessage(buildSimpleCommand(NGEN_COMMANDS.getVersion));
  const raw = await waitForStableResponse({ timeoutMs: 1500 });
  state.firmwareVersion = parseScalarResponse(raw);
  state.compatibleFirmware = parseFloat(state.firmwareVersion) >= minFirmwareVersion;
  clearReceivedBuffer();
};

// Sends a message to the serial port, wait for a response and return the value
const getValue = async (msg: string): Promise<string> => {
  clearReceivedBuffer();
  await sendMessage(buildSimpleCommand(msg));
  const raw = await waitForStableResponse({ timeoutMs: 1500 });
  const value = parseScalarResponse(raw);
  console.log("Received: " + value);
  clearReceivedBuffer();
  return value;
};

// Request file list
const requestFiles = async () => {
  toast.add({
    summary: "Requesting files from NGEN hardware..",
    life: 1000,
    severity: "secondary",
  });
  state.waiting = true;
  items.value = [];
  let lastError: unknown;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    clearReceivedBuffer();
    await sendMessage(buildSimpleCommand(NGEN_COMMANDS.getFileList));

    try {
      const raw = await waitForStableResponse({
        requiredToken: NGEN_RESPONSE_TOKENS.filesAvailable,
        timeoutMs: attempt === 0 ? 4000 : 6000,
        quietMs: 250,
      });
      applyParsedFiles(raw);
      clearReceivedBuffer();
      return;
    } catch (error) {
      lastError = error;
      const partialRaw = getReceivedBuffer();
      const parsed = parseFileListResponse(partialRaw);

      if (
        parsed.folders.length > 0 ||
        partialRaw.includes("FOLDER ") ||
        partialRaw.includes("Projects:") ||
        partialRaw.includes("MIDI Files:")
      ) {
        applyParsedFiles(partialRaw);
        clearReceivedBuffer();
        return;
      }

      if (attempt === 0) {
        await sleep(300);
      }
    }
  }

  state.waiting = false;
  clearReceivedBuffer();
  throw lastError instanceof Error
    ? lastError
    : new Error("File list request failed");
};

// Function to transform folderData into PriveVue Tree compatible items
const transformToTreeItems = (folderData: FileTreeFolder[]) => {
  return folderData.map((folder) => ({
    label: `${folder.folderName} (${folder.files.length})`,
    key: `${folder.folderNum}`,
    icon: "pi pi-folder",
    children: folder.files.map((file, index) => ({
      label: file, // Use an appropriate icon or remove if not needed
      key: `${folder.folderNum}_${index}`,
    })),
  }));
};

watch(
  () => state.files,
  (newFiles) => {
    items.value = transformToTreeItems(newFiles);
    state.waiting = false;
  },
  { immediate: true },
);

// Send message via serial port
const sendMessage = async (message: string) => {
  if (!state.port) return;
  state.busy = true;
  const writer = state.port.writable?.getWriter();
  if (writer) {
    const encoder = new TextEncoder();
    try {
      await writer.write(encoder.encode(message));
    } finally {
      writer.releaseLock();
    }
  }
  state.busy = false;
};

// Send data (U8 array) to serial port
const sendData = async (data: Uint8Array) => {
  if (!state.port) return;
  state.busy = true;
  const writer = state.port.writable?.getWriter();
  if (writer) {
    try {
      await writer.write(data);
    } finally {
      writer.releaseLock();
    }
  }
  state.busy = false;
};

// Request file content
const downloadFile = async (folder: string, file: string) => {
  console.log("Requesting file...");
  state.receivingFile = true;
  clearReceivedBuffer();
  await sendMessage(buildSendFileCommand(folder, file));
  const raw = await waitForStableResponse({
    requiredToken: NGEN_RESPONSE_TOKENS.fileTxEnd,
    timeoutMs: 10000,
    quietMs: 200,
  });
  await saveFile(raw);
  clearReceivedBuffer();
  state.receivingFile = false;
};

// Iterate through the selected files and download each item individually
const downloadSelected = async () => {
  const toDownload: string[] = [];

  for (let key in checked.value) {
    if (checked.value[key]["checked"] === true && key.includes("_")) {
      toDownload.push(key);
    }
  }

  for (const key of toDownload) {
    const [folder, file] = key.split("_");
    console.log("Downloading file " + folder + " / " + file);
    try {
      await downloadFile(folder, file);
    } catch (err) {
      console.error(err);
      toast.add({
        summary: "Download failed: " + key,
        life: 3000,
        severity: "error",
      });
    }
  }

  checked.value = {};
};

const updateProjectData = async (data: {
  name: string;
  description: string;
  data: number[];
}) => {
  state.projectData = data;
};

// Send delete file request to NGEN
const deleteFile = async (folder: string, file: string) => {
  await sendMessage(buildDeleteFileCommand(folder, file));
};

// Iterate through the selected files and delete items individually
const deleteSelected = async () => {
  let deletedCount = 0;
  state.deleteDialog = false;
  for (let key in checked.value) {
    if (checked.value[key]?.checked === true) {
      const file_info = key.split("_");
      const folder = file_info[0];
      const file = file_info[1];
      console.log("Deleting file " + folder + " / " + file);
      try {
        await deleteFile(folder, file);
        deletedCount += 1;
      } catch (error) {
        console.error(error);
        toast.add({
          summary: "Delete failed: " + key,
          life: 3000,
          severity: "error",
        });
      }
    }
  }
  if (deletedCount > 0) {
    checked.value = {};
    console.log("Updating files");
    await sleep(250);
    toast.add({
      summary: "Deleted " + deletedCount + " files",
      life: 5000,
      severity: "success",
    });
    await requestFiles();
  }
};

// Parse received U8 arrays and download received files (as U8 arrays)
const saveFile = async (raw = consumeReceivedBuffer()) => {
  const parsed = parseDownloadedFileResponse(raw);

  if (parsed.size === 0 || parsed.filename.length === 0) {
    toast.add({
      summary: "Error downloading file: " + parsed.filename,
      life: 1000,
      severity: "error",
    });
    return;
  }

  console.log("Expected size: " + parsed.size);

  if (parsed.bytes.length !== parsed.size) {
    toast.add({
      summary: "Error saving file: " + parsed.filename + " (failed filesize check)",
      life: 1000,
      severity: "error",
    });
    return;
  }

  toast.add({
    summary: "Saving file: " + parsed.filename + " (" + parsed.size + " bytes)",
    life: 1000,
    severity: "success",
  });

  // Download file
  const fileBuffer = parsed.bytes.buffer.slice(
    parsed.bytes.byteOffset,
    parsed.bytes.byteOffset + parsed.bytes.byteLength,
  ) as ArrayBuffer;

  const blob = new Blob([fileBuffer], {
    type: "application/octet-stream",
  });
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = parsed.filename;
  document.body.appendChild(link);
  link.click();
  URL.revokeObjectURL(url);
  document.body.removeChild(link);
};

// Send command to serial followed by a line break
const sendCommand = async (cmd: string) => {
  state.memoryInfo = "";
  state.infoSpinner = true;
  clearReceivedBuffer();
  await sendMessage(buildSimpleCommand(cmd));

  const requiredToken =
    cmd === NGEN_COMMANDS.getDeviceInfo
      ? NGEN_RESPONSE_TOKENS.deviceInfo
      : cmd === NGEN_COMMANDS.getTrackInfo
        ? NGEN_RESPONSE_TOKENS.trackInfo
        : undefined;

  const raw = await waitForStableResponse({
    requiredToken,
    timeoutMs: 2500,
    quietMs: 200,
  });

  state.infoSpinner = false;
  if (cmd === NGEN_COMMANDS.getDeviceInfo) {
    state.memoryInfo = parseDeviceInfo(raw).raw;
  } else if (cmd === NGEN_COMMANDS.getTrackInfo) {
    state.memoryInfo = parseTrackInfo(raw).raw;
  } else {
    state.memoryInfo = raw;
  }
  clearReceivedBuffer();
};
</script>

<template>
  <div class="flex flex-col space-y-4 items-center my-8">
    <Toast />

    <div class="flex flex-col items-center w-full space-y-6">
      <div
        class="flex flex-col gap-4 justify-center md:flex-row md:items-end md:justify-between w-3/4"
      >
        <Header :version="appVersion" ngen_logo="/img/NGENLogo.png" />
        <RequiredVersion :version="minFirmwareVersion" />
      </div>

      <Divider class="w-3/4" />

      <ClientOnly>
        <div
          v-if="!isWebSerialSupported"
          class="flex items-center justify-center py-2 text-red-500 border border-red-500 rounded-lg w-3/4 space-x-4"
        >
          <span class="animate-pulse pi pi-exclamation-triangle" />
          <p>
            Web Serial API is not supported in your browser. Use Chromium-based
            browsers.
          </p>
        </div>
      </ClientOnly>

      <div
        class="flex flex-col md:flex-row gap-4 justify-between items-center w-3/4 bg-black/10 px-6 py-4 rounded-l border border-white/10"
      >
        <SelectButton
          v-model="state.view"
          class="opacity-80"
          size="large"
          :options="availableViews"
          optionLabel="name"
          optionValue="value"
          :allowEmpty="false"
        />
        <div class="flex space-x-4 justify-center items-center">
          <span
            class="pi pi-angle-double-right opacity-20 animate-pulse"
            v-if="!state.isConnected"
            style="font-size: 24px"
          ></span>
          <Button
            :label="state.isConnected ? 'Disconnect' : 'Connect to NGEN'"
            :class="state.isConnected ? 'p-button-danger' : 'p-button-success'"
            @click="state.isConnected ? disconnect() : connect()"
          />
        </div>
      </div>
    </div>

    <div
      class="grid grid-cols-1 md:grid-cols-2 justify-center gap-4"
      :class="state.isConnected ? 'blur-none' : 'blur-[4px] opacity-20'"
      v-if="state.view == 0"
    >
      <div
        class="flex-auto border items-center justify-center border-white/10 rounded-md p-8 w-full space-y-4 h-[460px]"
      >
        <div class="flex items-center">
          <h2 class="text-white/80">FILE MANAGER</h2>
          <SelectButton
            v-if="
              state.isConnected &&
              state.compatibleFirmware &&
              state.storageLocation < 2
            "
            :disabled="state.waiting"
            v-model="state.storageLocation"
            class="ml-auto text-xs opacity-80"
            size="small"
            :options="storageOptions"
            optionValue="value"
            optionLabel="name"
            @value-change="setStorageLocation"
            :allowEmpty="false"
          />
        </div>
        <div class="grid grid-cols-4 gap-4">
          <Button
            label="Refresh"
            class="p-button-primary"
            icon="pi pi-refresh"
            size="small"
            variant="outlined"
            :disabled="!state.isConnected || !state.compatibleFirmware"
            @click="requestFiles"
          />
          <Button
            label="Download"
            class="p-button-primary"
            icon="pi pi-arrow-circle-down"
            size="small"
            :disabled="!hasFileSelected()"
            @click="downloadSelected"
          />

          <Button
            label="Delete"
            class="p-button-danger"
            icon="pi pi-trash"
            size="small"
            :disabled="!hasFileSelected()"
            @click="state.deleteDialog = true"
          />

          <Button
            label="Upload"
            class="p-button-primary"
            icon="pi pi-upload"
            size="small"
            :disabled="!state.isConnected || !state.compatibleFirmware"
            @click="state.saveDialog = true"
          />
        </div>
        <ScrollPanel style="width: 100%; height: 300px">
          <Tree
            :loading="state.waiting"
            :filter="true"
            filterMode="lenient"
            :value="items"
            v-model:selectionKeys="checked"
            selectionMode="checkbox"
            class="w-full md:w-[30rem] rounded-l bg-transparent"
          />
        </ScrollPanel>
      </div>

      <div
        class="font-mono flex flex-col w-full items-center space-y-4 space-x-4 bg-black/40 p-4 rounded-lg h-[460px]"
      >
        <div
          class="text-center my-1"
          :class="state.compatibleFirmware ? 'text-green-400' : 'text-white/20'"
          v-if="state.firmwareVersion.length > 0"
        >
          Device Firmware Version: {{ state.firmwareVersion }}
          <span
            class="pi pi-check-circle"
            v-if="state.compatibleFirmware"
          ></span>
        </div>
        <div
          v-if="!state.compatibleFirmware"
          class="flex flex-col space-y-4 items-center text-center justify-center py-4 text-red-500 border border-red-500 rounded-lg w-full"
        >
          <p>
            Incompatible Firmware Version<br />
            Please update NGEN to Firmware v{{ minFirmwareVersion }}
          </p>
          <Button
            as="a"
            href="https://ngen.spektroaudio.com/firmwareupdate/"
            icon="pi pi-link"
            target="_blank"
            class="text-xs px-6"
            label="Firmware Update - NGEN User Manual"
            size="small"
            severity="secondary"
            rounded
          />
        </div>
        <div
          v-show="state.compatibleFirmware && state.firmwareVersion.length > 0"
        >
          <div class="grid grid-cols-3 space-x-4">
            <Button
              class="text-xs px-6"
              label="Device Info"
              size="small"
              severity="secondary"
              rounded
              @click="sendCommand('i')"
            />
            <Button
              class="text-xs px-6"
              label="Track Info"
              size="small"
              severity="secondary"
              rounded
              @click="sendCommand('t')"
            />
            <Button
              class="text-xs px-6"
              label="Project Info"
              size="small"
              severity="secondary"
              rounded
              @click="sendCommand('p')"
            />
          </div>
          <ScrollPanel class="w-full h-[400px]">
            <!-- <p> -->

            <div class="flex justify-center mt-8" v-show="state.infoSpinner">
              <ProgressSpinner
                style="width: 50px; height: 50px"
                strokeWidth="8"
                fill="transparent"
                animationDuration=".5s"
              />
            </div>

            <pre
              class="p-4 rounded-md min-h-[200px] text-white/60 font-mono text-sm"
              >{{ state.memoryInfo }}</pre
            >
            <!-- </p> -->
          </ScrollPanel>
        </div>
      </div>
    </div>

    <Projects
      @projectData="updateProjectData"
      @send="sendProject"
      v-if="state.view == 1"
    />

    <!-- <div>{{ checked }}</div> -->

    <Footer :version="appVersion" />
  </div>

  <Dialog
    v-model:visible="state.saveDialog"
    modal
    header="Upload File"
    class="w-80"
  >
    <div
      class="text-center text-surface-500 text-white/50 font-mono font-thin text-sm dark:text-surface-400 block mb-8"
    >
      Select File Type to Upload
    </div>

    <div class="grid grid-cols-1 gap-2">
      <Button type="button" label="Project" @click="uploadFile(1)"></Button>
      <Button
        type="button"
        variant="outlined"
        label="MIDI File"
        @click="uploadFile(2)"
      ></Button>
      <Button
        type="button"
        variant="outlined"
        label="DrumGen Template"
        @click="uploadFile(3)"
      ></Button>
      <Button
        type="button"
        variant="outlined"
        label="NSL Script"
        @click="uploadFile(4)"
      ></Button>
      <Button
        type="button"
        variant="outlined"
        label="Load Project"
        @click="uploadFile(5)"
      ></Button>
    </div>
  </Dialog>

  <Dialog
    v-model:visible="state.deleteDialog"
    modal
    header="Delete Files?"
    class="w-80"
  >
    <div
      class="text-center text-surface-500 text-white/50 font-mono font-thin text-sm dark:text-surface-400 block mb-8"
    >
      <ScrollPanel style="width: 100%; max-height: 300px">
        <div
          v-for="(value, key) in selectedFiles()"
          :key="key"
          class="text-white/40 m-2"
        >
          - {{ key }} -
          <div v-for="item in value" class="text-white/100 m-2">
            {{ item }}
          </div>
        </div>
      </ScrollPanel>
    </div>

    <div class="flex items-center justify-center gap-2">
      <Button
        type="button"
        variant="outlined"
        class="p-button-secondary"
        label="Cancel"
        @click="state.deleteDialog = false"
      ></Button>

      <Button
        type="button"
        label="Delete"
        class="p-button-danger"
        @click="deleteSelected"
      ></Button>
    </div>
  </Dialog>

  <Dialog
    v-model:visible="state.receivingFile"
    modal
    header="Downloading file"
    class="w-80"
  >
    <div
      class="text-center text-surface-500 text-white/50 font-mono font-thin text-sm dark:text-surface-400 block mb-8"
    >
      <!-- <div class="mb-6">The file is being downloaded...</div> -->
      <ProgressBar
        class="mt-4"
        mode="indeterminate"
        style="height: 6px"
      ></ProgressBar>
    </div>
  </Dialog>
</template>

<style></style>

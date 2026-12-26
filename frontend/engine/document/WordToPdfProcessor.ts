import { convert } from "docx-to-pdf-wasm";
import { Inflate } from "fflate";
import { API_URL } from "@/lib/api";
import { getAccessToken, initializeAuth } from "@/lib/auth";
import { getAnonymousAccessToken } from "@/lib/anonymousAuth";

export type WordToPdfProgress = {
  phase: "loading-engine" | "converting" | "uploading";
  percent: number;
  message: string;
};

export type WordToPdfResult = {
  file: File;
  sourceName: string;
};

export type WordToPdfOptions = {
  signal?: AbortSignal;
  onProgress?: (progress: WordToPdfProgress) => void;
};

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function validateDocxArchive(bytes: Uint8Array) {
  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error("The selected file is not a valid DOCX ZIP container.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minimum = Math.max(0, bytes.length - 65_557);
  let endRecord = -1;
  for (let offset = bytes.length - 22; offset >= minimum; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      endRecord = offset;
      break;
    }
  }
  if (endRecord < 0) throw new Error("The DOCX package directory is missing or corrupted.");
  const commentLength = view.getUint16(endRecord + 20, true);
  if (endRecord + 22 + commentLength !== bytes.length) {
    throw new Error("The DOCX package has an invalid ZIP end record.");
  }
  const diskNumber = view.getUint16(endRecord + 4, true);
  const directoryDisk = view.getUint16(endRecord + 6, true);
  const entriesOnDisk = view.getUint16(endRecord + 8, true);
  const entries = view.getUint16(endRecord + 10, true);
  const centralSize = view.getUint32(endRecord + 12, true);
  const centralOffset = view.getUint32(endRecord + 16, true);
  if (
    diskNumber !== 0 || directoryDisk !== 0 || entriesOnDisk !== entries ||
    entries < 1 || entries > 10_000 || centralOffset >= bytes.length ||
    centralOffset + centralSize !== endRecord
  ) {
    throw new Error("The DOCX package contains an unsupported or invalid ZIP directory.");
  }
  let cursor = centralOffset;
  let expandedBytes = 0;
  const names = new Set<string>();
  const localEntryRanges: Array<{ start: number; end: number }> = [];
  const localHeaderOffsets = new Set<number>();
  for (let index = 0; index < entries; index += 1) {
    if (cursor + 46 > endRecord || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error("The DOCX package directory is invalid.");
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressed = view.getUint32(cursor + 20, true);
    const uncompressed = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const entryCommentLength = view.getUint16(cursor + 32, true);
    const startDisk = view.getUint16(cursor + 34, true);
    const externalAttributes = view.getUint32(cursor + 38, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);
    if (localHeaderOffsets.has(localHeaderOffset)) {
      throw new Error("The DOCX package contains overlapping ZIP entries.");
    }
    localHeaderOffsets.add(localHeaderOffset);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLength;
    const nextEntry = nameEnd + extraLength + entryCommentLength;
    if (
      nameEnd > endRecord || nextEntry > endRecord || startDisk !== 0 ||
      localHeaderOffset + 30 > centralOffset || (flags & 1) !== 0 ||
      (flags & ~(0x0008 | 0x0800 | (method === 8 ? 0x0006 : 0))) !== 0 ||
      (method !== 0 && method !== 8) ||
      compressed === 0xffffffff || uncompressed === 0xffffffff ||
      view.getUint32(localHeaderOffset, true) !== 0x04034b50
    ) {
      throw new Error("The DOCX package uses encryption or unsupported ZIP extensions.");
    }
    const localFlags = view.getUint16(localHeaderOffset + 6, true);
    const localMethod = view.getUint16(localHeaderOffset + 8, true);
    const localCrc = view.getUint32(localHeaderOffset + 14, true);
    const localCompressed = view.getUint32(localHeaderOffset + 18, true);
    const localUncompressed = view.getUint32(localHeaderOffset + 22, true);
    const localNameLength = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLength = view.getUint16(localHeaderOffset + 28, true);
    const localNameStart = localHeaderOffset + 30;
    const localNameEnd = localNameStart + localNameLength;
    const localDataStart = localNameEnd + localExtraLength;
    const localDataEnd = localDataStart + compressed;
    let localEntryEnd = localDataEnd;
    if (
      localNameEnd > centralOffset || localDataStart > centralOffset ||
      localDataEnd > centralOffset ||
      localFlags !== flags || localMethod !== method || localNameLength !== nameLength ||
      ((flags & 0x0008) === 0 &&
        (localCrc !== expectedCrc || localCompressed !== compressed || localUncompressed !== uncompressed))
    ) {
      throw new Error("The DOCX package contains inconsistent ZIP entry headers.");
    }
    if ((flags & 0x0008) !== 0) {
      const matchesDescriptor = (descriptorStart: number) =>
        descriptorStart + 12 <= centralOffset &&
        view.getUint32(descriptorStart, true) === expectedCrc &&
        view.getUint32(descriptorStart + 4, true) === compressed &&
        view.getUint32(descriptorStart + 8, true) === uncompressed;
      const hasDescriptorSignature =
        localDataEnd + 4 <= centralOffset && view.getUint32(localDataEnd, true) === 0x08074b50;
      // When the CRC itself equals the optional signature, both layouts are
      // syntactically possible. Prefer whichever layout matches all central values.
      const signedDescriptorStart = localDataEnd + 4;
      const unsignedDescriptorMatches = matchesDescriptor(localDataEnd);
      const signedDescriptorMatches = hasDescriptorSignature && matchesDescriptor(signedDescriptorStart);
      if (!unsignedDescriptorMatches && !signedDescriptorMatches) {
        throw new Error("The DOCX package contains an invalid ZIP data descriptor.");
      }
      localEntryEnd = signedDescriptorMatches && !unsignedDescriptorMatches
        ? signedDescriptorStart + 12
        : localDataEnd + 12;
    }
    localEntryRanges.push({ start: localHeaderOffset, end: localEntryEnd });
    localEntryRanges.sort((a, b) => a.start - b.start);
    for (let rangeIndex = 1; rangeIndex < localEntryRanges.length; rangeIndex += 1) {
      if (localEntryRanges[rangeIndex].start < localEntryRanges[rangeIndex - 1].end) {
        throw new Error("The DOCX package contains overlapping ZIP entries.");
      }
    }
    const name = new TextDecoder().decode(bytes.subarray(nameStart, nameEnd));
    const localName = new TextDecoder().decode(bytes.subarray(localNameStart, localNameEnd));
    if (localName !== name) {
      throw new Error("The DOCX package contains inconsistent ZIP entry filenames.");
    }
    const unixMode = (externalAttributes >>> 16) & 0xffff;
    if (
      !name || name.startsWith("/") || name.includes(String.fromCharCode(92)) ||
      /^[a-z]:/i.test(name) || name.split("/").includes("..") ||
      (unixMode & 0xf000) === 0xa000 || names.has(name)
    ) {
      throw new Error("The DOCX package contains an unsafe or duplicate file path.");
    }
    if (/vbaProject\.bin$/i.test(name)) {
      throw new Error("Macro-enabled Word documents are not supported.");
    }
    const maxExpandedBytes = 250 * 1024 * 1024;
    const remainingBudget = maxExpandedBytes - expandedBytes;
    if (
      uncompressed > remainingBudget ||
      (compressed === 0 ? uncompressed > 0 : uncompressed / compressed > 200)
    ) {
      throw new Error("The DOCX package expands beyond the safe processing limit.");
    }

    const compressedData = bytes.subarray(localDataStart, localDataStart + compressed);
    let uncompressedData: Uint8Array;
    if (method === 0) {
      uncompressedData = compressedData;
    } else {
      const chunks: Uint8Array[] = [];
      let actualSize = 0;
      let exceededDeclaredSize = false;
      const inflater = new Inflate((chunk) => {
        actualSize += chunk.length;
        if (actualSize > uncompressed || actualSize > remainingBudget) {
          exceededDeclaredSize = true;
          throw new Error("The DOCX package expands beyond the safe processing limit.");
        }
        chunks.push(chunk);
      });
      try {
        inflater.push(compressedData, true);
      } catch {
        if (exceededDeclaredSize) {
          throw new Error("The DOCX package expands beyond the safe processing limit.");
        }
        throw new Error("The DOCX package contains a corrupted ZIP entry.");
      }
      uncompressedData = new Uint8Array(actualSize);
      let outputOffset = 0;
      for (const chunk of chunks) {
        uncompressedData.set(chunk, outputOffset);
        outputOffset += chunk.length;
      }
    }
    if (uncompressedData.length !== uncompressed || crc32(uncompressedData) !== expectedCrc) {
      throw new Error("The DOCX package contains a ZIP entry with invalid size or checksum.");
    }
    names.add(name);
    expandedBytes += uncompressedData.length;
    cursor = nextEntry;
  }
  localEntryRanges.sort((a, b) => a.start - b.start);
  for (let index = 1; index < localEntryRanges.length; index += 1) {
    if (localEntryRanges[index].start < localEntryRanges[index - 1].end) {
      throw new Error("The DOCX package contains overlapping ZIP entries.");
    }
  }
  if (cursor !== centralOffset + centralSize) {
    throw new Error("The DOCX package directory is invalid.");
  }
  if (!names.has("[Content_Types].xml") || !names.has("word/document.xml")) {
    throw new Error("The ZIP file is not a valid Word DOCX document.");
  }
}

let wasmModulePromise: Promise<WebAssembly.Module> | null = null;

async function getWasmModule() {
  if (!wasmModulePromise) {
    wasmModulePromise = fetch("/wasm/docx-to-pdf.wasm", { cache: "force-cache" })
      .then(async (response) => {
        if (!response.ok) throw new Error("The Word conversion engine could not be loaded.");
        return WebAssembly.compile(await response.arrayBuffer());
      })
      .catch((error) => {
        wasmModulePromise = null;
        throw error;
      });
  }
  return wasmModulePromise;
}

function outputFile(bytes: Uint8Array, sourceName: string) {
  if (bytes.length < 5 || new TextDecoder("ascii").decode(bytes.slice(0, 5)) !== "%PDF-") {
    throw new Error("The conversion engine did not produce a valid PDF.");
  }
  const name = sourceName.replace(/\.(docx?|DOCX?)$/i, "") + ".pdf";
  const safeBuffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(safeBuffer).set(bytes);
  return new File([safeBuffer], name, { type: "application/pdf" });
}

export class WordToPdfProcessor {
  async convert(file: File, options: WordToPdfOptions = {}): Promise<WordToPdfResult> {
    const extension = file.name.split(".").pop()?.toLowerCase();
    if (extension !== "doc" && extension !== "docx") {
      throw new Error("Choose a DOC or DOCX file. Macro-enabled DOCM files are not supported.");
    }
    if (file.size === 0) throw new Error("The selected Word document is empty.");
    if (options.signal?.aborted) throw new DOMException("Conversion cancelled.", "AbortError");

    if (extension === "doc") {
      const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
      if (signature.length !== 8 || signature.some((value, index) => value !== [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1][index])) {
        throw new Error("The selected file is not a valid legacy Word DOC document.");
      }
      options.onProgress?.({
        phase: "uploading",
        percent: 5,
        message: "Sending legacy DOC to iePDF's secure conversion worker",
      });
      await initializeAuth(API_URL);
      const token = getAccessToken() ?? await getAnonymousAccessToken();
      const form = new FormData();
      form.append("file", file, file.name);
      const response = await fetch(`${API_URL.replace(/\/+$/, "")}/word-to-pdf`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        cache: "no-store",
        signal: options.signal,
      });
      if (!response.ok) {
        let message = "The secure DOC conversion worker could not convert this file.";
        try {
          const body: unknown = await response.json();
          if (typeof body === "object" && body !== null && "detail" in body && typeof body.detail === "string") {
            message = body.detail;
          }
        } catch {
          // Keep the controlled fallback message.
        }
        throw new Error(message);
      }
      const blob = await response.blob();
      return {
        sourceName: file.name,
        file: outputFile(new Uint8Array(await blob.arrayBuffer()), file.name),
      };
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (options.signal?.aborted) throw new DOMException("Conversion cancelled.", "AbortError");
    validateDocxArchive(bytes);

    options.onProgress?.({
      phase: "loading-engine",
      percent: 0,
      message: "Loading the private DOCX conversion engine",
    });
    const wasmModule = await getWasmModule();
    if (options.signal?.aborted) throw new DOMException("Conversion cancelled.", "AbortError");
    options.onProgress?.({
      phase: "converting",
      percent: 20,
      message: "Converting DOCX locally in your browser",
    });
    const result = await convert(wasmModule, bytes);
    if (options.signal?.aborted) throw new DOMException("Conversion cancelled.", "AbortError");
    return {
      sourceName: file.name,
      file: outputFile(new Uint8Array(result), file.name),
    };
  }
}

import { convert } from "docx-to-pdf-wasm";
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
  return new File([bytes], name, { type: "application/pdf" });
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
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await convert(wasmModule, bytes);
    return {
      sourceName: file.name,
      file: outputFile(new Uint8Array(result), file.name),
    };
  }
}

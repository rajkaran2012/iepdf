export type WordToPdfProgress = {
  phase: "loading-engine" | "converting";
  percent: number;
  message: string;
};

export type WordToPdfResult = {
  file: File;
  sourceName: string;
};

export class WordToPdfProcessor {
  private converter: {
    initialize(): Promise<void>;
    convert(
      data: Uint8Array,
      options: { outputFormat: string },
      filename: string,
    ): Promise<{ data: Uint8Array | ArrayBuffer; filename?: string; mimeType?: string }>;
  } | null = null;

  async initialize(onProgress?: (progress: WordToPdfProgress) => void) {
    if (this.converter) return;
    if (!("crossOriginIsolated" in window) || !window.crossOriginIsolated) {
      throw new Error(
        "Your browser session does not support the isolated document-conversion engine. Please use an up-to-date Chrome or Edge browser.",
      );
    }
    onProgress?.({
      phase: "loading-engine",
      percent: 0,
      message: "Loading the private document conversion engine (first use may be large)…",
    });
    const { WorkerBrowserConverter, createWasmPaths } = await import(
      "@matbee/libreoffice-converter/browser"
    );
    const converter = new WorkerBrowserConverter({
      ...createWasmPaths("/wasm/"),
      onProgress: (info: { percent?: number; message?: string }) => {
        onProgress?.({
          phase: "loading-engine",
          percent: Math.max(0, Math.min(100, Number(info.percent ?? 0))),
          message: info.message ?? "Preparing conversion engine",
        });
      },
    });
    await converter.initialize();
    this.converter = converter;
  }

  async convert(
    file: File,
    onProgress?: (progress: WordToPdfProgress) => void,
  ): Promise<WordToPdfResult> {
    const extension = file.name.split(".").pop()?.toLowerCase();
    if (extension !== "doc" && extension !== "docx") {
      throw new Error("Choose a DOC or DOCX file. Macro-enabled DOCM files are not supported.");
    }
    if (file.size === 0) throw new Error("The selected Word document is empty.");
    await this.initialize(onProgress);
    if (!this.converter) throw new Error("The document conversion engine could not be initialized.");

    onProgress?.({
      phase: "converting",
      percent: 0,
      message: "Converting Word document to PDF",
    });
    const input = new Uint8Array(await file.arrayBuffer());
    const result = await this.converter.convert(
      input,
      { outputFormat: "pdf" },
      file.name,
    );
    const bytes = result.data instanceof Uint8Array
      ? result.data
      : new Uint8Array(result.data);
    if (bytes.length < 5 || new TextDecoder("ascii").decode(bytes.slice(0, 5)) !== "%PDF-") {
      throw new Error("The conversion engine did not produce a valid PDF.");
    }
    const outputName = file.name.replace(/\.(docx?|DOCX?)$/i, "") + ".pdf";
    return {
      sourceName: file.name,
      file: new File([bytes], outputName, { type: "application/pdf" }),
    };
  }
}

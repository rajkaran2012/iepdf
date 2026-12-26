"use client";

import { useRef, useState } from "react";
import { zipSync } from "fflate";
import ToolLayout from "@/components/layout/ToolLayout";
import useToast from "@/hooks/useToast";
import { getEffectivePlan } from "@/lib/effectivePlan";
import { reserveBrowserTask } from "@/lib/taskReservation";
import { PdfToWordProcessor } from "@/engine/document/PdfToWordProcessor";
import { WordToPdfProcessor } from "@/engine/document/WordToPdfProcessor";

type Mode = "pdf-to-word" | "word-to-pdf";
type FileStatus = "queued" | "converting" | "done" | "failed" | "cancelled";
type WorkspaceFile = {
  id: string;
  file: File;
  status: FileStatus;
  progress: number;
  message: string;
  output?: File;
  error?: string;
  warnings?: string[];
  password: string;
  ocrPages?: number[];
};

const TITLES = {
  "pdf-to-word": {
    title: "PDF to Word",
    description: "Convert PDF documents into editable Word files. Scanned pages can be recognized with OCR.",
    accept: ".pdf,application/pdf",
    output: ".docx",
    button: "Convert to Word",
  },
  "word-to-pdf": {
    title: "Word to PDF",
    description: "Convert DOC and DOCX documents into searchable PDF files directly in your browser whenever supported.",
    accept: ".doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    output: ".pdf",
    button: "Convert to PDF",
  },
} as const;

export function getUniqueArchiveFileName(outputName: string, usedNames: Set<string>): string {
  const originalName = outputName.replace(/[\\/]/g, "_").trim() || "converted-file";
  const extensionIndex = originalName.lastIndexOf(".");
  const baseName = extensionIndex > 0 ? originalName.slice(0, extensionIndex) : originalName;
  const extension = extensionIndex > 0 ? originalName.slice(extensionIndex) : "";
  let archiveName = originalName;
  let duplicateIndex = 2;
  while (usedNames.has(archiveName.toLowerCase())) {
    archiveName = `${baseName} (${duplicateIndex})${extension}`;
    duplicateIndex += 1;
  }
  usedNames.add(archiveName.toLowerCase());
  return archiveName;
}

function downloadFile(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function downloadFilesAsZip(files: File[], mode: Mode) {
  const entries: Record<string, Uint8Array> = {};
  const usedNames = new Set<string>();
  for (const file of files) {
    const archiveName = getUniqueArchiveFileName(file.name, usedNames);
    entries[archiveName] = new Uint8Array(await file.arrayBuffer());
  }
  const archive = zipSync(entries, { level: 6 });
  downloadFile(new File([archive], `${mode}-converted.zip`, { type: "application/zip" }));
}

export default function DocumentConversionWorkspace({ mode }: { mode: Mode }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const cancelledRef = useRef(false);
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [ocrLanguage, setOcrLanguage] = useState("eng");
  const copy = TITLES[mode];

  const updateFile = (id: string, update: Partial<WorkspaceFile>) => {
    setFiles((current) => current.map((item) => item.id === id ? { ...item, ...update } : item));
  };

  const addFiles = async (incoming: File[]) => {
    if (!incoming.length || busy) return;
    try {
      const plan = await getEffectivePlan();
      const limits = plan.tools[mode];
      const valid = incoming.filter((file) => {
        const extension = file.name.split(".").pop()?.toLowerCase();
        const allowed = mode === "pdf-to-word"
          ? extension === "pdf"
          : extension === "doc" || extension === "docx";
        if (!allowed) return false;
        if (file.size <= 0 || file.size > limits.max_file_size_bytes) return false;
        return true;
      });
      if (valid.length !== incoming.length) {
        throw new Error(`Some files are unsupported, empty, or exceed your plan's ${Math.round(limits.max_file_size_bytes / 1048576)} MiB per-file limit.`);
      }
      const existingSize = files.reduce((sum, item) => sum + item.file.size, 0);
      const incomingSize = valid.reduce((sum, file) => sum + file.size, 0);
      if (files.length + valid.length > limits.max_files) {
        throw new Error(`Your ${plan.plan_id.toUpperCase()} plan allows up to ${limits.max_files} files per conversion task.`);
      }
      if (existingSize + incomingSize > limits.max_total_size_bytes) {
        throw new Error(`Your plan allows ${Math.round(limits.max_total_size_bytes / 1048576)} MiB combined per conversion task.`);
      }
      setFiles((current) => [...current, ...valid.map((file) => ({
        id: crypto.randomUUID(),
        file,
        status: "queued" as const,
        progress: 0,
        message: "Ready",
        password: "",
      }))]);
    } catch (error) {
      toast.error({ title: "Unable to add files", message: error instanceof Error ? error.message : "Unable to add these files." });
    }
    if (inputRef.current) inputRef.current.value = "";
  };

  const convertItems = async (selected: WorkspaceFile[]) => {
    if (busy || selected.length === 0) return;
    setBusy(true);
    cancelledRef.current = false;
    const completedOutputs: File[] = [];
    try {
      const pdfProcessor = mode === "pdf-to-word" ? new PdfToWordProcessor() : null;
      const wordProcessor = mode === "word-to-pdf" ? new WordToPdfProcessor() : null;

      for (const item of selected) {
        if (cancelledRef.current) {
          updateFile(item.id, { status: "cancelled", message: "Cancelled" });
          continue;
        }
        updateFile(item.id, { status: "converting", progress: 0, message: "Starting conversion", error: undefined });
        try {
          const isLegacyDoc = mode === "word-to-pdf" && item.file.name.toLowerCase().endsWith(".doc");
          if (!isLegacyDoc) await reserveBrowserTask(mode);
          if (pdfProcessor) {
            const result = await pdfProcessor.convert(item.file, {
              password: item.password || undefined,
              ocrLanguage,
              onProgress: (progress) => {
                const percent = progress.phase === "generating"
                  ? 95
                  : Math.min(90, Math.round((progress.completed / Math.max(progress.total, 1)) * 90));
                updateFile(item.id, { progress: percent, message: progress.message });
              },
            });
            updateFile(item.id, {
              status: "done",
              progress: 100,
              message: "Conversion completed",
              output: result.file,
              warnings: result.warnings,
              ocrPages: result.ocrPages,
            });
            completedOutputs.push(result.file);
          } else if (wordProcessor) {
            const result = await wordProcessor.convert(item.file, {
              onProgress: (progress) => updateFile(item.id, {
                progress: progress.percent,
                message: progress.message,
              }),
            });
            updateFile(item.id, {
              status: "done",
              progress: 100,
              message: "Conversion completed",
              output: result.file,
            });
            completedOutputs.push(result.file);
          }
        } catch (error) {
          updateFile(item.id, {
            status: "failed",
            progress: 0,
            message: "Conversion failed",
            error: error instanceof Error ? error.message : "Unable to convert this file.",
          });
        }
      }
    } catch (error) {
      toast.error({ title: "Conversion could not start", message: error instanceof Error ? error.message : "Unable to reserve this conversion task." });
      if (completedOutputs.length === 1) {
        downloadFile(completedOutputs[0]);
      } else if (completedOutputs.length > 1) {
        await downloadFilesAsZip(completedOutputs, mode);
      }
    } finally {
      setBusy(false);
    }
  };

  const removeFile = (id: string) => setFiles((current) => current.filter((item) => item.id !== id));
  const downloadZip = async () => {
    const completed = files.filter((item) => item.output);
    if (!completed.length) return;
    const entries: Record<string, Uint8Array> = {};
    const usedNames = new Set<string>();
    for (const item of completed) {
      const archiveName = getUniqueArchiveFileName(item.output!.name, usedNames);
      entries[archiveName] = new Uint8Array(await item.output!.arrayBuffer());
    }
    const archive = zipSync(entries, { level: 6 });
    downloadFile(new File([archive], mode + "-converted.zip", { type: "application/zip" }));
  };

  const queued = files.filter((item) => item.status === "queued" || item.status === "failed" || item.status === "cancelled");

  return (
    <ToolLayout title={copy.title} description={copy.description} wide>
      <div className="mx-auto w-full max-w-5xl">
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={copy.accept}
          className="hidden"
          onChange={(event) => void addFiles(Array.from(event.target.files ?? []))}
        />

        <div
          onDragOver={(event) => { event.preventDefault(); if (!busy) setDragActive(true); }}
          onDragLeave={(event) => { event.preventDefault(); setDragActive(false); }}
          onDrop={(event) => { event.preventDefault(); setDragActive(false); void addFiles(Array.from(event.dataTransfer.files ?? [])); }}
          className={`rounded-2xl border-2 border-dashed p-8 text-center transition ${dragActive ? "border-[#5B5CE2] bg-indigo-50" : "border-slate-300 bg-white"}`}
        >
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-[#5B5CE2]">
            <span className="text-xl font-bold" aria-hidden="true">{mode === "pdf-to-word" ? "PDF" : "DOC"}</span>
          </div>
          <h2 className="mt-4 text-lg font-semibold text-slate-900">Drop your files here</h2>
          <p className="mt-1 text-sm text-slate-500">Or select files from your device. Your current Free or Paid limits apply.</p>
          <button type="button" onClick={() => inputRef.current?.click()} disabled={busy} className="mt-5 rounded-xl bg-[#5B5CE2] px-5 py-3 text-sm font-semibold text-white hover:bg-[#4D4FC7] disabled:opacity-50">
            Choose files
          </button>
          {mode === "pdf-to-word" && (
            <div className="mx-auto mt-5 flex max-w-sm items-center justify-center gap-3 text-sm text-slate-600">
              <label htmlFor="ocr-language">OCR language</label>
              <select id="ocr-language" value={ocrLanguage} onChange={(event) => setOcrLanguage(event.target.value)} className="rounded-lg border border-slate-300 bg-white px-3 py-2">
                <option value="eng">English</option>
                <option value="hin">Hindi</option>
                <option value="eng+hin">English + Hindi</option>
              </select>
            </div>
          )}
        </div>

        {files.length > 0 && (
          <section className="mt-6 rounded-2xl border border-slate-200 bg-white shadow-sm" aria-labelledby="conversion-files-heading">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-5">
              <div>
                <h2 id="conversion-files-heading" className="font-semibold text-slate-900">Conversion workspace</h2>
                <p className="mt-1 text-sm text-slate-500">{files.length} file(s) · {files.filter((item) => item.status === "done").length} completed</p>
              </div>
              <button type="button" onClick={() => setFiles([])} disabled={busy} className="text-sm font-medium text-slate-500 hover:text-slate-900 disabled:opacity-50">Clear all</button>
            </div>
            <ul className="divide-y divide-slate-100">
              {files.map((item) => (
                <li key={item.id} className="p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="break-all text-sm font-semibold text-slate-900">{item.file.name}</p>
                      <p className="mt-1 text-xs text-slate-500">{(item.file.size / 1048576).toFixed(2)} MB · {item.message}</p>
                      {item.status === "converting" && (
                        <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label={`Conversion progress for ${item.file.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={item.progress}>
                          <div className="h-full rounded-full bg-[#5B5CE2] transition-all" style={{ width: `${item.progress}%` }} />
                        </div>
                      )}
                      {mode === "pdf-to-word" && item.status !== "done" && (
                        <div className="mt-3 max-w-sm">
                          <label className="text-xs font-medium text-slate-600" htmlFor={`password-${item.id}`}>PDF password (if required)</label>
                          <input id={`password-${item.id}`} type="password" autoComplete="off" value={item.password} onChange={(event) => updateFile(item.id, { password: event.target.value })} disabled={busy} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" placeholder="Enter password" />
                        </div>
                      )}
                      {item.error && <p className="mt-2 text-sm text-red-600">{item.error}</p>}
                      {item.warnings?.map((warning) => <p key={warning} className="mt-2 text-xs text-amber-700">{warning}</p>)}
                      {item.ocrPages?.length ? <p className="mt-1 text-xs text-slate-500">OCR applied to page(s): {item.ocrPages.join(", ")}</p> : null}
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      {item.output && <button type="button" onClick={() => downloadFile(item.output!)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">Download</button>}
                      {item.status === "failed" && !busy && <button type="button" onClick={() => void convertItems([item])} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">Retry</button>}
                      <button type="button" onClick={() => removeFile(item.id)} disabled={busy} aria-label={`Remove ${item.file.name}`} className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-500 hover:bg-slate-50 disabled:opacity-50">Remove</button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-3 border-t border-slate-100 p-5">
              {!busy ? (
                <button type="button" onClick={() => void convertItems(queued)} disabled={!queued.length} className="rounded-xl bg-[#5B5CE2] px-5 py-3 text-sm font-semibold text-white hover:bg-[#4D4FC7] disabled:opacity-50">
                  {copy.button}
                </button>
              ) : (
                <button type="button" onClick={() => { cancelledRef.current = true; }} className="rounded-xl border border-red-300 px-5 py-3 text-sm font-semibold text-red-700 hover:bg-red-50">Cancel after current file</button>
              )}
              <button type="button" onClick={() => void downloadZip()} disabled={!files.some((item) => item.output)} className="rounded-xl border border-slate-300 px-5 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Download completed as ZIP</button>
            </div>
          </section>
        )}
        <p className="mt-5 text-center text-xs leading-5 text-slate-500">
          PDF and DOCX conversion runs locally in your browser. Legacy DOC files use iePDF’s isolated conversion worker. Conversion quality can vary with complex layouts, fonts, tables and scanned documents.
        </p>
      </div>
    </ToolLayout>
  );
}

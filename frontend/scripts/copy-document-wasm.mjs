import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(root, "node_modules/docx-to-pdf-wasm/build/docx-to-pdf.wasm");
const destination = resolve(root, "public/wasm/docx-to-pdf.wasm");

if (!existsSync(source)) {
  throw new Error("docx-to-pdf-wasm binary is missing. Run pnpm install before building.");
}

mkdirSync(dirname(destination), { recursive: true });
cpSync(source, destination);
console.info("Prepared the local DOCX-to-PDF WebAssembly runtime.");

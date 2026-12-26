import { cpSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const copy = (source, destination) => {
  if (!existsSync(source)) throw new Error(`Required conversion asset is missing: ${source}`);
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination);
};

copy(
  resolve(root, "node_modules/docx-to-pdf-wasm/build/docx-to-pdf.wasm"),
  resolve(root, "public/wasm/docx-to-pdf.wasm"),
);

copy(
  resolve(root, "node_modules/tesseract.js/dist/worker.min.js"),
  resolve(root, "public/tesseract/worker.min.js"),
);

const require = createRequire(resolve(root, "package.json"));
const tesseractCoreEntry = require.resolve("tesseract.js-core", {
  paths: [resolve(root, "node_modules/tesseract.js")],
});
const coreSource = dirname(tesseractCoreEntry);
const coreDestination = resolve(root, "public/tesseract/core");
for (const name of [
  "tesseract-core.wasm.js",
  "tesseract-core-simd.wasm.js",
  "tesseract-core-lstm.wasm.js",
  "tesseract-core-simd-lstm.wasm.js",
]) {
  copy(resolve(coreSource, name), resolve(coreDestination, name));
}

for (const language of ["eng", "hin"]) {
  copy(
    resolve(root, `node_modules/@tesseract.js-data/${language}/4.0.0_best_int/${language}.traineddata.gz`),
    resolve(root, `public/tesseract/lang/${language}.traineddata.gz`),
  );
}

console.info("Prepared local document-conversion and OCR WebAssembly assets.");

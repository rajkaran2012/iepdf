export type OcrWordBox = {
  text: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  confidence?: number;
};

export type PositionedOcrLine = {
  text: string;
  /** Coordinates are in the rendered page's top-left origin, in CSS pixels. */
  left: number;
  top: number;
  width: number;
  height: number;
};

function median(values: number[]) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Reconstructs OCR lines from Tesseract word-level bounding boxes.
 * Tesseract's boxes use a top-left page origin; preserve that coordinate
 * system so callers can merge these lines with PDF.js text using the
 * corresponding viewport coordinates.
 */
export function groupOcrWordsIntoLines(words: OcrWordBox[]): PositionedOcrLine[] {
  const valid = words
    .filter((word) =>
      word.text.trim().length > 0 &&
      [word.bbox.x0, word.bbox.y0, word.bbox.x1, word.bbox.y1].every(Number.isFinite) &&
      word.bbox.x1 > word.bbox.x0 &&
      word.bbox.y1 > word.bbox.y0 &&
      (word.confidence === undefined || word.confidence >= 0),
    )
    .map((word) => ({
      text: word.text.trim(),
      left: word.bbox.x0,
      top: word.bbox.y0,
      right: word.bbox.x1,
      bottom: word.bbox.y1,
      centerY: (word.bbox.y0 + word.bbox.y1) / 2,
      width: word.bbox.x1 - word.bbox.x0,
      height: word.bbox.y1 - word.bbox.y0,
    }))
    .sort((a, b) => a.centerY - b.centerY || a.left - b.left);

  if (valid.length === 0) return [];

  const typicalHeight = median(valid.map((word) => word.height));
  const verticalTolerance = Math.max(2, typicalHeight * 0.45);
  const groups: typeof valid[] = [];

  for (const word of valid) {
    const matching = groups.find((group) => {
      const center = group.reduce((sum, item) => sum + item.centerY, 0) / group.length;
      return Math.abs(center - word.centerY) <= verticalTolerance;
    });
    if (matching) matching.push(word);
    else groups.push([word]);
  }

  return groups
    .map((group) => {
      const ordered = [...group].sort((a, b) => a.left - b.left);
      const text = ordered.reduce((result, word, index) => {
        if (index === 0) return word.text;
        const previous = ordered[index - 1];
        const gap = word.left - previous.right;
        const estimatedCharacterWidth = previous.width / Math.max(previous.text.length, 1);
        return result + (gap > Math.max(1, estimatedCharacterWidth * 0.25) ? " " : "") + word.text;
      }, "");
      const left = Math.min(...ordered.map((word) => word.left));
      const top = Math.min(...ordered.map((word) => word.top));
      const right = Math.max(...ordered.map((word) => word.right));
      const bottom = Math.max(...ordered.map((word) => word.bottom));
      return { text, left, top, width: right - left, height: bottom - top };
    })
    .sort((a, b) => a.top - b.top || a.left - b.left);
}

export type ToolDefinition = {
  title: string;
  shortTitle: string;
  href: string;
  description: string;
  icon: "merge" | "split" | "compress" | "pdf-to-jpg" | "jpg-to-pdf" | "pdf-to-word" | "word-to-pdf";
  featured?: boolean;
};

export const TOOL_REGISTRY: readonly ToolDefinition[] = [
  {
    title: "Merge PDF",
    shortTitle: "Merge PDF",
    href: "/merge-pdf",
    description: "Combine multiple PDF files into one document.",
    icon: "merge",
    featured: true,
  },
  {
    title: "Split PDF",
    shortTitle: "Split PDF",
    href: "/split-pdf",
    description: "Extract pages from a PDF into separate files.",
    icon: "split",
    featured: true,
  },
  {
    title: "Compress PDF",
    shortTitle: "Compress PDF",
    href: "/compress-pdf",
    description: "Reduce PDF file size for easier sharing and storage.",
    icon: "compress",
    featured: true,
  },
  {
    title: "PDF to JPG",
    shortTitle: "PDF → JPG",
    href: "/pdf-to-jpg",
    description: "Convert PDF pages into JPG images.",
    icon: "pdf-to-jpg",
    featured: true,
  },
  {
    title: "JPG to PDF",
    shortTitle: "JPG → PDF",
    href: "/jpg-to-pdf",
    description: "Create a PDF from JPG or PNG images.",
    icon: "jpg-to-pdf",
    featured: true,
  },
  {
    title: "PDF to Word",
    shortTitle: "PDF → Word",
    href: "/pdf-to-word",
    description: "Convert PDF documents into editable Word files with OCR support.",
    icon: "pdf-to-word",
    featured: true,
  },
  {
    title: "Word to PDF",
    shortTitle: "Word → PDF",
    href: "/word-to-pdf",
    description: "Convert DOC and DOCX documents into searchable PDF files.",
    icon: "word-to-pdf",
    featured: true,
  },
];

export const MVP_TOOL_COUNT = TOOL_REGISTRY.length;

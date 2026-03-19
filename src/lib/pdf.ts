export type PdfHandle = import('pdfjs-dist').PDFDocumentProxy;

let pdfJsPromise: Promise<typeof import('pdfjs-dist')> | null = null;

async function getPdfJs() {
  if (!pdfJsPromise) {
    pdfJsPromise = Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]).then(([pdfjsLib, workerModule]) => {
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerModule.default;
      return pdfjsLib;
    });
  }

  return pdfJsPromise;
}

export async function loadPdfFromBlob(blob: Blob): Promise<PdfHandle> {
  const pdfjsLib = await getPdfJs();
  const bytes = await blob.arrayBuffer();
  const task = pdfjsLib.getDocument({ data: bytes });
  return task.promise;
}

export async function renderPdfPage(
  pdf: PdfHandle,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  zoom: number,
) {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: zoom });
  const context = canvas.getContext('2d');

  if (!context) {
    throw new Error('Could not acquire canvas rendering context.');
  }

  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.floor(viewport.width * ratio);
  canvas.height = Math.floor(viewport.height * ratio);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;

  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvas, canvasContext: context, viewport }).promise;
  return { width: viewport.width, height: viewport.height };
}

export async function sha256OfFile(file: File) {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

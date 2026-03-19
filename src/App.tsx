import { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReaderDoc } from './lib/db';
import { deleteDoc, getAllDocs, getSetting, getStoredDoc, saveImportedDoc, setSetting, sortDocsByActivity, updateDoc } from './lib/db';
import { loadPdfFromBlob, renderPdfPage, sha256OfFile, type PdfHandle } from './lib/pdf';

const DEFAULT_ZOOM = 1.35;
const MIN_ZOOM = 0.8;
const MAX_ZOOM = 2.3;
const ZOOM_STEP = 0.1;

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [docs, setDocs] = useState<ReaderDoc[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [activeDoc, setActiveDoc] = useState<ReaderDoc | null>(null);
  const [pdf, setPdf] = useState<PdfHandle | null>(null);
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(0);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [status, setStatus] = useState('Import a PDF to start reading.');
  const [isRendering, setIsRendering] = useState(false);
  const [wakeEnabled, setWakeEnabled] = useState(true);
  const [wakeSupported, setWakeSupported] = useState(false);
  const [wakeActive, setWakeActive] = useState(false);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const activeDocRef = useRef<ReaderDoc | null>(null);
  const openRequestRef = useRef(0);

  const refreshDocs = useCallback(async () => {
    const all = await getAllDocs();
    setDocs(all);
  }, []);

  const upsertDoc = useCallback((doc: ReaderDoc, makeActive = false) => {
    setDocs((current) => {
      const nextDocs = current.some((item) => item.id === doc.id)
        ? current.map((item) => (item.id === doc.id ? doc : item))
        : [doc, ...current];
      return sortDocsByActivity(nextDocs);
    });

    if (makeActive) {
      setActiveDocId(doc.id);
      setActiveDoc(doc);
      return;
    }

    setActiveDoc((current) => (current?.id === doc.id ? doc : current));
  }, []);

  const saveProgress = useCallback(
    async (overrides?: Partial<Pick<ReaderDoc, 'lastPage' | 'pageCount' | 'zoom'>>) => {
      const currentDoc = activeDocRef.current;
      if (!currentDoc) return;

      const now = new Date().toISOString();
      const updated: ReaderDoc = {
        ...currentDoc,
        lastPage: overrides?.lastPage ?? page,
        pageCount: overrides?.pageCount ?? pageCount,
        zoom: overrides?.zoom ?? zoom,
        updatedAt: now,
        lastOpenedAt: now,
      };

      upsertDoc(updated, true);
      await updateDoc(updated.id, {
        lastPage: updated.lastPage,
        pageCount: updated.pageCount,
        zoom: updated.zoom,
        updatedAt: updated.updatedAt,
        lastOpenedAt: updated.lastOpenedAt,
      });
      await setSetting('lastOpenDocId', updated.id);
    },
    [page, pageCount, upsertDoc, zoom],
  );

  const releaseWakeLock = useCallback(async () => {
    try {
      if (wakeLockRef.current?.release) {
        await wakeLockRef.current.release();
      }
    } catch (error) {
      console.warn('Wake lock release failed', error);
    } finally {
      wakeLockRef.current = null;
      setWakeActive(false);
    }
  }, []);

  const requestWakeLock = useCallback(async () => {
    if (!wakeEnabled || !wakeSupported || document.visibilityState !== 'visible') {
      return;
    }

    if (wakeLockRef.current && !wakeLockRef.current.released) {
      return;
    }

    try {
      const sentinel = await navigator.wakeLock.request('screen');
      wakeLockRef.current = sentinel;
      setWakeActive(true);
      sentinel.addEventListener('release', () => {
        if (wakeLockRef.current === sentinel) {
          wakeLockRef.current = null;
        }
        setWakeActive(false);
      });
    } catch (error) {
      console.warn('Wake lock request failed', error);
      setWakeActive(false);
    }
  }, [wakeEnabled, wakeSupported]);

  const openStoredDoc = useCallback(async (docId: string) => {
    setStatus('Opening PDF…');
    const requestId = ++openRequestRef.current;

    try {
      const storedDoc = await getStoredDoc(docId);
      if (!storedDoc) {
        if (requestId !== openRequestRef.current) {
          return;
        }

        setStatus('This PDF is missing from local storage. Import it again.');
        return;
      }

      const { blob, ...doc } = storedDoc;
      const initialPage = doc.lastPage || 1;
      const initialZoom = doc.zoom || DEFAULT_ZOOM;

      setPdf(null);
      setActiveDocId(doc.id);
      setActiveDoc(doc);
      setPage(initialPage);
      setZoom(initialZoom);
      setPageCount(doc.pageCount || 0);

      const loadedPdf = await loadPdfFromBlob(blob);
      if (requestId !== openRequestRef.current) {
        return;
      }

      const now = new Date().toISOString();
      const normalizedPage = Math.min(Math.max(1, initialPage), loadedPdf.numPages);
      const openedDoc: ReaderDoc = {
        ...doc,
        lastPage: normalizedPage,
        zoom: initialZoom,
        pageCount: loadedPdf.numPages,
        updatedAt: now,
        lastOpenedAt: now,
      };

      setPdf(loadedPdf);
      setPage(normalizedPage);
      setPageCount(loadedPdf.numPages);
      upsertDoc(openedDoc, true);
      setStatus('Ready to read.');

      await updateDoc(openedDoc.id, {
        lastPage: openedDoc.lastPage,
        zoom: openedDoc.zoom,
        pageCount: openedDoc.pageCount,
        updatedAt: openedDoc.updatedAt,
        lastOpenedAt: openedDoc.lastOpenedAt,
      });
      await setSetting('lastOpenDocId', openedDoc.id);
    } catch (error) {
      if (requestId !== openRequestRef.current) {
        return;
      }

      console.error(error);
      setPdf(null);
      setPageCount(0);
      setStatus('Could not open this PDF.');
    }
  }, [upsertDoc]);

  const onImport = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    event.target.value = '';

    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!isPdf) {
      setStatus('Please choose a PDF file.');
      return;
    }

    setStatus('Importing PDF…');
    const requestId = ++openRequestRef.current;
    try {
      const id = await sha256OfFile(file);
      const existing = await getStoredDoc(id);

      if (existing) {
        setStatus('PDF already imported. Opening saved copy…');
        await openStoredDoc(id);
        return;
      }

      const loadedPdf = await loadPdfFromBlob(file);
      if (requestId !== openRequestRef.current) {
        return;
      }

      const now = new Date().toISOString();
      const doc: ReaderDoc = {
        id,
        title: file.name.replace(/\.pdf$/i, ''),
        mimeType: file.type || 'application/pdf',
        size: file.size,
        createdAt: now,
        updatedAt: now,
        lastOpenedAt: now,
        lastPage: 1,
        pageCount: loadedPdf.numPages,
        zoom: DEFAULT_ZOOM,
      };

      await saveImportedDoc({
        ...doc,
        blob: file,
      });
      await setSetting('lastOpenDocId', doc.id);

      if (requestId !== openRequestRef.current) {
        return;
      }

      setPdf(loadedPdf);
      setPage(1);
      setPageCount(loadedPdf.numPages);
      setZoom(DEFAULT_ZOOM);
      upsertDoc(doc, true);
      setStatus('Ready to read.');
    } catch (error) {
      console.error(error);
      setStatus('Could not import this PDF.');
    }
  }, [openStoredDoc, upsertDoc]);

  const removeDoc = useCallback(async (docId: string) => {
    const removingActiveDoc = docId === activeDocId;

    if (removingActiveDoc) {
      openRequestRef.current += 1;
      setPdf(null);
      setActiveDoc(null);
      setActiveDocId(null);
      setPage(1);
      setPageCount(0);
      setZoom(DEFAULT_ZOOM);
      setStatus('Document removed. Import another PDF to continue.');
      await releaseWakeLock();
    }

    await deleteDoc(docId);
    setDocs((current) => current.filter((doc) => doc.id !== docId));
  }, [activeDocId, releaseWakeLock]);

  useEffect(() => {
    activeDocRef.current = activeDoc;
  }, [activeDoc]);

  useEffect(() => {
    setWakeSupported('wakeLock' in navigator && typeof navigator.wakeLock?.request === 'function');
    void refreshDocs();

    let cancelled = false;

    void getSetting('lastOpenDocId').then((lastId) => {
      if (!cancelled && lastId) {
        void openStoredDoc(lastId);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [openStoredDoc, refreshDocs]);

  useEffect(() => {
    if (!pdf || !canvasRef.current) return;
    let cancelled = false;

    const run = async () => {
      setIsRendering(true);
      try {
        await renderPdfPage(pdf, page, canvasRef.current!, zoom);
        if (!cancelled) {
          setStatus(`Page ${page} of ${pdf.numPages}`);
          await saveProgress({ lastPage: page, pageCount: pdf.numPages, zoom });
        }
      } catch (error) {
        console.error(error);
        if (!cancelled) {
          setStatus('Could not render this page.');
        }
      } finally {
        if (!cancelled) {
          setIsRendering(false);
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [page, pdf, saveProgress, zoom]);

  useEffect(() => {
    if (!pdf) {
      void releaseWakeLock();
      return;
    }

    void requestWakeLock();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void requestWakeLock();
      } else {
        void releaseWakeLock();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      void releaseWakeLock();
    };
  }, [pdf, releaseWakeLock, requestWakeLock]);

  useEffect(() => {
    if (!wakeEnabled) {
      void releaseWakeLock();
      return;
    }
    if (pdf) {
      void requestWakeLock();
    }
  }, [pdf, releaseWakeLock, requestWakeLock, wakeEnabled]);

  useEffect(() => {
    const handleBeforeUnload = () => {
      void saveProgress();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [saveProgress]);

  const canGoPrev = page > 1;
  const canGoNext = pageCount > 0 && page < pageCount;

  const subtitle = useMemo(() => {
    if (!activeDoc) {
      return 'A focused mobile PDF reader that keeps the page awake and remembers where you stopped.';
    }

    const approxMB = (activeDoc.size / (1024 * 1024)).toFixed(1);
    return `${activeDoc.title} • ${pageCount || activeDoc.pageCount || '?'} pages • ${approxMB} MB`;
  }, [activeDoc, pageCount]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">Readlo</p>
          <h1>Read your PDFs without the screen going dark.</h1>
          <p className="subtitle">{subtitle}</p>
        </div>
        <label className="import-button">
          <input type="file" accept="application/pdf" onChange={onImport} hidden />
          Import PDF
        </label>
      </header>

      <main className="layout">
        <aside className="library-panel card">
          <div className="section-head">
            <h2>Your library</h2>
            <span>{docs.length} saved</span>
          </div>

          {docs.length === 0 ? (
            <div className="empty-state">
              <p>No PDFs imported yet.</p>
              <p>Bring in a book once and Readlo will remember it locally on your phone.</p>
            </div>
          ) : (
            <div className="doc-list">
              {docs.map((doc) => (
                <div key={doc.id} className={`doc-item ${doc.id === activeDocId ? 'active' : ''}`}>
                  <button className="doc-open" onClick={() => void openStoredDoc(doc.id)}>
                    <strong>{doc.title}</strong>
                    <span>Resume page {doc.lastPage}</span>
                  </button>
                  <button className="doc-delete" onClick={() => void removeDoc(doc.id)} aria-label={`Delete ${doc.title}`}>
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </aside>

        <section className="reader-panel card">
          <div className="reader-toolbar">
            <div className="toolbar-group">
              <button onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={!canGoPrev || isRendering}>
                Prev
              </button>
              <button onClick={() => setPage((current) => Math.min(pageCount || current, current + 1))} disabled={!canGoNext || isRendering}>
                Next
              </button>
            </div>

            <div className="toolbar-group page-jump">
              <label>
                Page
                <input
                  type="number"
                  min={1}
                  max={pageCount || 1}
                  value={page}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    if (Number.isFinite(next)) {
                      setPage(Math.min(Math.max(1, next), pageCount || 1));
                    }
                  }}
                  disabled={!pdf}
                />
              </label>
              <span>/ {pageCount || '—'}</span>
            </div>

            <div className="toolbar-group">
              <button onClick={() => setZoom((value) => Math.max(MIN_ZOOM, Number((value - ZOOM_STEP).toFixed(2))))} disabled={!pdf}>
                A-
              </button>
              <button onClick={() => setZoom((value) => Math.min(MAX_ZOOM, Number((value + ZOOM_STEP).toFixed(2))))} disabled={!pdf}>
                A+
              </button>
            </div>
          </div>

          <div className="reader-meta">
            <label className="toggle">
              <input
                type="checkbox"
                checked={wakeEnabled}
                onChange={(event) => setWakeEnabled(event.target.checked)}
                disabled={!wakeSupported}
              />
              <span>Keep screen awake while reading</span>
            </label>
            <span className={`pill ${wakeActive ? 'on' : ''}`}>
              {wakeSupported ? (wakeActive ? 'Wake lock active' : 'Wake lock idle') : 'Wake lock unsupported'}
            </span>
          </div>

          <div className="reader-stage">
            {pdf ? (
              <div className="canvas-wrap">
                <canvas ref={canvasRef} className="reader-canvas" />
              </div>
            ) : (
              <div className="reader-placeholder">
                <h3>Import a PDF book</h3>
                <p>Readlo stores books in your browser, keeps your place, and resumes from the same page next time.</p>
              </div>
            )}
          </div>

          <div className="status-row">
            <span>{status}</span>
            <span>{isRendering ? 'Rendering…' : pdf ? `Zoom ${Math.round(zoom * 100)}%` : 'Waiting for PDF'}</span>
          </div>
        </section>
      </main>
    </div>
  );
}

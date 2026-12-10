'use client';

import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { Button, Notice } from './primitives';

/** Render one page at a time. PDF bytes and worker stay on this app's origin. */
export function PdfPreview({ src, title = 'Document PDF preview', filename = 'document.pdf' }: { src: string; title?: string; filename?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [width, setWidth] = useState(0);
  const [text, setText] = useState('');
  const [state, setState] = useState<'loading' | 'rendering' | 'ready' | 'error'>('loading');
  useEffect(() => {
    let active = true;
    let task: PDFDocumentLoadingTask | undefined;
    setState('loading'); setPdf(null); setPage(1); setText('');
    void (async () => {
      try {
        const viewer = await import('pdfjs-dist');
        if (!active) return;
        viewer.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
        task = viewer.getDocument({ url: src, useSystemFonts: true });
        const document = await task.promise;
        if (active) setPdf(document);
      } catch { if (active) setState('error'); }
    })();
    return () => { active = false; void task?.destroy().catch(() => undefined); };
  }, [src, attempt]);
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const measure = () => setWidth(Math.floor(container.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const container = host.current;
    if (!pdf || !width || !container) return;
    let active = true;
    let render: RenderTask | undefined;
    setState('rendering'); setText('');
    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `${title}, page ${page} of ${pdf.numPages}`);
    container.replaceChildren(canvas);
    void (async () => {
      try {
        const pdfPage = await pdf.getPage(page);
        if (!active) return;
        const original = pdfPage.getViewport({scale: 1});
        const viewport = pdfPage.getViewport({scale: Math.min(width, 1400) / original.width});
        const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(8000000 / (viewport.width * viewport.height)));
        canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
        canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
        render = pdfPage.render({canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0]});
        await render.promise;
        if (!active) return;
        setState('ready');
        // A scanned PDF can render successfully without extractable text.
        // Optional text extraction must never hide a successfully rendered page.
        const content = await pdfPage.getTextContent().catch(() => null);
        if (active && content) setText(content.items.map(item => 'str' in item ? item.str : '').join(' '));
      } catch { if (active) setState('error'); }
    })();
    return () => { active = false; render?.cancel(); canvas.remove(); };
  }, [pdf, page, width, title]);
  return <div className="stack ds-pdf-preview">
    <nav className="cluster" aria-label="PDF preview alternatives">
      <a className="ds-button" data-variant="secondary" href={src} target="_blank" rel="noopener noreferrer">Open PDF in a new tab</a>
      <a className="ds-button" data-variant="secondary" href={src} download={filename}>Save PDF copy</a>
      <Button variant="secondary" onClick={() => setAttempt(value => value + 1)}>Reload preview</Button>
    </nav>
    {pdf && <nav className="cluster" aria-label="PDF pages">
      <Button variant="secondary" disabled={page === 1} onClick={() => setPage(value => value - 1)}>Previous page</Button>
      <span role="status">Page {page} of {pdf.numPages}</span>
      <Button variant="secondary" disabled={page === pdf.numPages} onClick={() => setPage(value => value + 1)}>Next page</Button>
    </nav>}
    {(state === 'loading' || state === 'rendering') && <p role="status">Loading PDF preview…</p>}
    {state === 'error' && <Notice tone="warning">The preview could not be rendered. Reload it, open the PDF in a new tab or save a copy using the controls above.</Notice>}
    <div ref={host} aria-label={title} aria-busy={state === 'loading' || state === 'rendering'} hidden={state === 'error'} />
    {text && state === 'ready' && <details><summary>Read page text</summary><p>{text}</p></details>}
  </div>;
}

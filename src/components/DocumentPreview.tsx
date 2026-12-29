import React, { useEffect, useRef, useState } from 'react';
import { base64, csvRows, fileBytes, fileType, zipEntries, zipFile } from '../lib/document-files';
import ArchiveReader from './ArchiveReader';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
export type PreviewFile = { path: string; type: string; data: string };
function Table({ rows }: { rows: string[][] }) {
  return (
    <div className="documentTable">
      <table>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) =>
                i === 0 ? (
                  <th key={j} scope="col">
                    {cell}
                  </th>
                ) : (
                  <td key={j}>{cell}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <p>This sheet is empty.</p>}
    </div>
  );
}
function Spreadsheet({ file }: { file: PreviewFile }) {
  const [sheets, setSheets] = useState<{ name: string; rows: string[][] }[]>([]),
    [selected, setSelected] = useState(0),
    [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    setSheets([]);
    setSelected(0);
    setError('');
    void (async () => {
      const bytes = fileBytes(file.data);
      zipEntries(bytes);
      const { default: ExcelJS } = await import('exceljs');
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(bytes as any);
      const result = book.worksheets.map((sheet) => {
        if (
          sheet.rowCount > 10000 ||
          sheet.columnCount > 200 ||
          sheet.rowCount * sheet.columnCount > 200000
        )
          throw new Error('Sheet is too large to preview.');
        const rows: string[][] = [];
        sheet.eachRow({ includeEmpty: true }, (row) => {
          const cells: string[] = [];
          for (let col = 1; col <= sheet.columnCount; col++) {
            const cell = row.getCell(col);
            cells.push(
              cell.type === ExcelJS.ValueType.Formula && cell.result === undefined
                ? '=' + cell.formula
                : cell.text,
            );
          }
          rows.push(cells);
        });
        return { name: sheet.name, rows };
      });
      if (!cancelled) setSheets(result);
    })().catch((e) => {
      if (!cancelled) setError(String(e));
    });
    return () => {
      cancelled = true;
    };
  }, [file.data]);
  return (
    <section className="spreadsheetPreview">
      {error ? (
        <p role="alert">{error}</p>
      ) : !sheets.length ? (
        <p role="status">Opening workbook…</p>
      ) : (
        <>
          <nav aria-label="Workbook sheets">
            {sheets.map((s, i) => (
              <button key={i} aria-pressed={selected === i} onClick={() => setSelected(i)}>
                {s.name}
              </button>
            ))}
          </nav>
          <h2>{sheets[selected].name}</h2>
          <Table rows={sheets[selected].rows} />
          <small>
            Saved cell values are shown. Formulas without saved results are displayed as formulas.
          </small>
        </>
      )}
    </section>
  );
}
function Pdf({ file }: { file: PreviewFile }) {
  const target = useRef<HTMLDivElement>(null),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    let task: import('pdfjs-dist').PDFDocumentLoadingTask | undefined;
    const container = target.current!;
    container.replaceChildren();
    setError('');
    setLoading(true);
    void (async () => {
      const pdfjs = await import('pdfjs-dist');
      if (cancelled) return;
      if (!pdfjs.GlobalWorkerOptions.workerPort)
        pdfjs.GlobalWorkerOptions.workerPort = new Worker(
          new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url),
          { type: 'module' },
        );
      task = pdfjs.getDocument({
        data: fileBytes(file.data),
        disableFontFace: true,
        useSystemFonts: true,
      });
      const doc = await task.promise;
      for (let n = 1; n <= doc.numPages && !cancelled; n++) {
        const page = await doc.getPage(n);
        if (cancelled) return;
        const viewport = page.getViewport({
          scale: Math.min(1.5, 1600 / page.getViewport({ scale: 1 }).width),
        });
        const figure = document.createElement('figure'),
          canvas = document.createElement('canvas'),
          caption = document.createElement('figcaption');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', `Page ${n} of ${doc.numPages}`);
        caption.textContent = `Page ${n} of ${doc.numPages}`;
        figure.append(caption, canvas);
        container.append(figure);
        await page.render({ canvas, viewport }).promise;
        const content = await page.getTextContent();
        if (cancelled) return;
        const details = document.createElement('details'),
          summary = document.createElement('summary'),
          text = document.createElement('p');
        summary.textContent = 'Page text';
        text.textContent = content.items.map((item) => ('str' in item ? item.str : '')).join(' ');
        details.append(summary, text);
        figure.append(details);
        canvas.dataset.rendered = 'true';
      }
      if (!cancelled) setLoading(false);
    })().catch((e) => {
      if (!cancelled) {
        setError(String(e));
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
      void task?.destroy();
    };
  }, [file.data]);
  return (
    <section className="pdfPreview">
      {loading && <p role="status">Rendering PDF pages…</p>}
      {error && <p role="alert">{error}</p>}
      <div ref={target} />
    </section>
  );
}
function Archive({ file }: { file: PreviewFile }) {
  const [selected, setSelected] = useState<PreviewFile | null>(null),
    [error, setError] = useState('');
  const archive = React.useMemo(() => {
    try {
      const bytes = fileBytes(file.data);
      return { bytes, entries: zipEntries(bytes) };
    } catch (e) {
      return { error: String(e) };
    }
  }, [file.data]);
  const paths = React.useMemo(() => archive.entries?.map((e) => e.name) || [], [archive]);
  if (!archive.entries) return <p role="alert">{archive.error}</p>;
  const { bytes, entries } = archive;
  if (paths.some((p) => fileType(p) === 'text/markdown'))
    return <ArchiveReader bytes={bytes} paths={paths} />;
  function open(name: string) {
    try {
      setError('');
      setSelected({ path: name, type: fileType(name), data: base64(zipFile(bytes, name)) });
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <section className="archivePreview">
      {error ? <p role="alert">{error}</p> : null}
      {selected ? (
        <>
          <button onClick={() => setSelected(null)}>← Back to archive</button>
          <h2>{selected.path}</h2>
          <DocumentPreview key={selected.path} file={selected} />
        </>
      ) : (
        <>
          <h2>Archive contents</h2>
          <p>{entries.length} files · Select a file to preview it.</p>
          <ul>
            {entries.map((e, i) => (
              <li key={i}>
                <button onClick={() => open(e.name)}>{e.name}</button>
                <small>{e.size.toLocaleString()} bytes</small>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
export default function DocumentPreview({ file }: { file: PreviewFile }) {
  if (file.type === 'application/pdf') return <Pdf file={file} />;
  if (file.type.includes('spreadsheetml')) return <Spreadsheet file={file} />;
  if (file.type === 'application/zip') return <Archive file={file} />;
  if (file.type.startsWith('image/'))
    return (
      <img
        className="artifactImage"
        src={`data:${file.type};base64,${file.data}`}
        alt={file.path}
      />
    );
  const text = new TextDecoder().decode(fileBytes(file.data));
  if (file.type === 'text/csv') return <Table rows={csvRows(text)} />;
  if (file.type === 'text/markdown')
    return (
      <article className="artifactMarkdown">
        <Markdown skipHtml remarkPlugins={[remarkGfm]}>
          {text}
        </Markdown>
      </article>
    );
  return (
    <pre className="artifactText">
      {text.includes('\u0000') ? 'This binary format has no browser preview.' : text}
    </pre>
  );
}

import { useRef, useState } from 'react';

/* Drop a file, or tap to choose one. The zone is the <label> of a real file
 * input, so it works on a phone (no drag and drop there) and with a keyboard. */
export default function DropZone({ onFile, busy, disabled, title, sub }) {
  const inputRef = useRef(null);
  const [over, setOver] = useState(false);

  const take = (file) => {
    if (!file || busy || disabled) return;
    onFile(file);
  };

  return (
    <label
      className={`sd-drop${over ? ' is-over' : ''}${busy ? ' is-busy' : ''}`}
      onDragOver={(e) => { e.preventDefault(); if (!busy && !disabled) setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        take(e.dataTransfer.files?.[0]);
      }}
    >
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="ca-sr-only"
        aria-label="Supplier document (PDF)"
        disabled={busy || disabled}
        onChange={(e) => {
          take(e.target.files?.[0]);
          if (inputRef.current) inputRef.current.value = '';
        }}
      />
      <span className="sd-drop-title">{busy ? 'Reading…' : title}</span>
      {sub && <span className="sd-drop-sub">{sub}</span>}
      {!busy && <span className="ca-btn ca-btn-ghost ca-btn-sm sd-drop-btn" aria-hidden="true">Choose a PDF</span>}
    </label>
  );
}

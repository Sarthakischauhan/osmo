'use client';

import { useState } from 'react';

export default function CopyCommand({ label, code }) {
  const [copied, setCopied] = useState(false);

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  }

  return (
    <div className="code-card">
      <div className="code-head">
        <span>{label}</span>
        <button type="button" className="copy-btn" onClick={onCopy} aria-label={`Copy ${label} commands`}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre><code>{code}</code></pre>
    </div>
  );
}

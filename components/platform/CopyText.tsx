"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Button } from "@/components/ui/button";

/** A value in monospace with a copy button. The button says Copied for a moment after it works. */
export function CopyText({ value, copyLabel, copiedLabel, testId }: { value: string; copyLabel: string; copiedLabel: string; testId?: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be refused; the value stays visible and selectable.
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code data-testid={testId} className="rounded-md border border-line bg-canvas px-2 py-1 font-mono text-dense text-ink [overflow-wrap:anywhere]">
        {value}
      </code>
      <Button variant="secondary" size="sm" onClick={copy} aria-live="polite">
        {copied ? <Check {...ICON_INLINE} /> : <Copy {...ICON_INLINE} />}
        {copied ? copiedLabel : copyLabel}
      </Button>
    </div>
  );
}

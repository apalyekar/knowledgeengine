"use client";

import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/studio/Notice";
import { postJson } from "@/components/studio/postJson";

type ConfirmActionProps = {
  /** The button that starts the action. */
  label: string;
  /** What will happen, shown under the button and again while confirming. */
  help: string;
  confirmLabel: string;
  cancelLabel: string;
  workingLabel: string;
  doneMessage: string;
  url: string;
  disabled?: boolean;
  variant?: "secondary" | "destructive";
  size?: "default" | "sm";
  /** Called after the action succeeded, for example to refresh the screen. */
  onDone?: () => void;
  testId?: string;
};

/**
 * A button for an action that replaces workspace data. The first click asks to confirm in place, the second
 * sends the request. The outcome is announced, and focus moves to it.
 */
export function ConfirmAction({
  label,
  help,
  confirmLabel,
  cancelLabel,
  workingLabel,
  doneMessage,
  url,
  disabled = false,
  variant = "secondary",
  size = "default",
  onDone,
  testId,
}: ConfirmActionProps) {
  const [stage, setStage] = useState<"idle" | "confirm" | "working">("idle");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const helpId = useId();
  const resultRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);

  async function run() {
    setStage("working");
    const error = await postJson(url);
    setResult(error ? { ok: false, text: error } : { ok: true, text: doneMessage });
    setStage("idle");
    if (!error) onDone?.();
    requestAnimationFrame(() => resultRef.current?.focus());
  }

  return (
    <div className="flex flex-col items-start gap-2" data-testid={testId}>
      <p id={helpId} className="text-dense text-ink-secondary">
        {help}
      </p>
      {stage === "idle" ? (
        <Button
          ref={startRef}
          variant="secondary"
          size={size}
          disabled={disabled}
          aria-describedby={helpId}
          onClick={() => {
            setResult(null);
            setStage("confirm");
            requestAnimationFrame(() => confirmRef.current?.focus());
          }}
        >
          {label}
        </Button>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button ref={confirmRef} variant={variant} size={size} disabled={stage === "working"} aria-describedby={helpId} onClick={run}>
            {stage === "working" ? workingLabel : confirmLabel}
          </Button>
          <Button
            variant="ghost"
            size={size}
            disabled={stage === "working"}
            onClick={() => {
              setStage("idle");
              requestAnimationFrame(() => startRef.current?.focus());
            }}
          >
            {cancelLabel}
          </Button>
        </div>
      )}
      <div ref={resultRef} tabIndex={-1} aria-live="polite" className="w-full outline-none">
        {result ? <Notice tone={result.ok ? "success" : "danger"}>{result.text}</Notice> : null}
      </div>
    </div>
  );
}

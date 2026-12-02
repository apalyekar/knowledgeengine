"use client";

import { useId } from "react";
import { MessageCircleQuestion } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Button } from "@/components/ui/button";
import type { Suggestion } from "@/lib/answer/suggestions";
import { cn } from "@/lib/utils";

/**
 * Topics with approved answers, offered after a decline. Each is a button that asks its question. The label is
 * shown as a heading, or kept for screen readers only when the reply itself already introduces the topics.
 */
export function SuggestionList({
  suggestions,
  label,
  showLabel = true,
  disabled = false,
  onPick,
  className,
  id,
  testId = "suggestions",
  small = false,
}: {
  suggestions: Suggestion[];
  label: string;
  showLabel?: boolean;
  disabled?: boolean;
  onPick: (question: string) => void;
  className?: string;
  id?: string;
  testId?: string;
  /** A small group heading under a larger label (the advocate example groups). */
  small?: boolean;
}) {
  const headingId = useId();
  if (suggestions.length === 0) return null;
  return (
    <div id={id} data-testid={testId} className={cn("flex flex-col gap-2", className)}>
      <p id={headingId} className={showLabel ? (small ? "text-caption font-semibold tracking-wide text-ink-muted uppercase" : "text-dense font-semibold text-ink-secondary") : "sr-only"}>
        {label}
      </p>
      <ul aria-labelledby={headingId} className="flex flex-wrap gap-2">
        {suggestions.map((s) => (
          <li key={s.question} className="max-w-full">
            <Button
              variant="secondary"
              size="sm"
              data-testid="suggestion"
              data-question={s.question}
              disabled={disabled}
              onClick={() => onPick(s.question)}
              className="h-auto min-h-9 max-w-full justify-start py-1.5 text-left whitespace-normal"
            >
              <MessageCircleQuestion {...ICON_INLINE} className="text-ink-muted" />
              <span>{s.label}</span>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

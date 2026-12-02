"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { REVIEW_SCREEN } from "@/lib/copy/studio";
import { cn } from "@/lib/utils";
import { FieldError, textareaClass } from "./fields";
import { Notice } from "./Notice";
import { Panel } from "./Panel";
import { postJson } from "./postJson";

type Decision = "approved" | "changes_requested" | "rejected";
type Message = { tone: "success" | "danger"; text: string } | null;

/** Runs a POST, shows the outcome and refreshes the server data on success. */
function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [refreshing, startRefresh] = useTransition();
  const run = async (url: string, body: unknown, success: string) => {
    setBusy(true);
    setMessage(null);
    const error = await postJson(url, body);
    setBusy(false);
    if (error) {
      setMessage({ tone: "danger", text: error });
      return false;
    }
    setMessage({ tone: "success", text: success });
    startRefresh(() => router.refresh());
    return true;
  };
  return { run, busy: busy || refreshing, message };
}

const radioRow =
  "flex cursor-pointer items-center gap-2 rounded-md border border-line px-3 py-2 text-body text-ink has-checked:border-brand-700 has-checked:bg-brand-50 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand-700";
const radioInput = "size-4 accent-brand-700 focus-visible:outline-none";

type DecisionPanelProps = {
  unitId: string;
  /** The stage waiting for a decision, or null when nothing is waiting. */
  stage: "peer" | "legal" | "clinical" | null;
  stageLabel: string;
  /** Why the viewer can't decide, or null when they can. */
  blocked: string | null;
  readOnly: boolean;
};

/**
 * Spec 7.8 decisions: Approve, Request changes (comment required), Reject (comment required). Legal approval
 * also needs the attestation checkbox.
 */
export function DecisionPanel({ unitId, stage, stageLabel, blocked, readOnly }: DecisionPanelProps) {
  const { run, busy, message } = useAction();
  const [decision, setDecision] = useState<Decision>("approved");
  const [comment, setComment] = useState("");
  const [attested, setAttested] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const ids = { comment: useId(), attest: useId() };

  const needComment = decision !== "approved" && !comment.trim();
  const needAttest = stage === "legal" && decision === "approved" && !attested;
  const disabled = readOnly || Boolean(blocked) || busy;

  return (
    <Panel title={REVIEW_SCREEN.decisionTitle} id="decision">
      <div className="flex flex-col gap-4">
        {blocked ? <Notice>{blocked}</Notice> : null}
        {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
        {!blocked && stage ? (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (needComment || needAttest) {
                setShowErrors(true);
                return;
              }
              setShowErrors(false);
              void run(
                `/api/internal/units/${encodeURIComponent(unitId)}/review`,
                { decision, comment: comment.trim(), attestation: stage === "legal" ? attested : false },
                REVIEW_SCREEN.decided[decision],
              );
            }}
          >
            <p className="text-dense text-ink-secondary">{stageLabel}</p>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-body font-semibold text-ink">
                {REVIEW_SCREEN.decisionLegend}
              </legend>
              {(
                [
                  ["approved", REVIEW_SCREEN.approve],
                  ["changes_requested", REVIEW_SCREEN.requestChanges],
                  ["rejected", REVIEW_SCREEN.reject],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className={radioRow}>
                  <input
                    type="radio"
                    name="decision"
                    value={value}
                    checked={decision === value}
                    disabled={disabled}
                    onChange={() => setDecision(value)}
                    className={radioInput}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={ids.comment} className="text-body font-semibold text-ink">
                {REVIEW_SCREEN.commentLabel}
              </label>
              <textarea
                id={ids.comment}
                value={comment}
                rows={3}
                maxLength={2000}
                disabled={disabled}
                aria-invalid={showErrors && needComment ? true : undefined}
                aria-describedby={`${ids.comment}-help${showErrors && needComment ? ` ${ids.comment}-error` : ""}`}
                onChange={(e) => setComment(e.target.value)}
                className={textareaClass}
              />
              <p id={`${ids.comment}-help`} className="text-dense text-ink-muted">
                {decision === "approved" ? REVIEW_SCREEN.commentHelpOptional : REVIEW_SCREEN.commentHelpRequired}
              </p>
              {showErrors && needComment ? <FieldError id={`${ids.comment}-error`}>{REVIEW_SCREEN.commentRequired}</FieldError> : null}
            </div>
            {stage === "legal" ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={ids.attest} className="flex cursor-pointer items-start gap-2 rounded-md bg-legal-tint px-3 py-2 text-body text-ink">
                  <input
                    id={ids.attest}
                    type="checkbox"
                    checked={attested}
                    disabled={disabled}
                    aria-invalid={showErrors && needAttest ? true : undefined}
                    aria-describedby={showErrors && needAttest ? `${ids.attest}-error` : undefined}
                    onChange={(e) => setAttested(e.target.checked)}
                    className="mt-0.5 size-4 shrink-0 accent-brand-700"
                  />
                  {REVIEW_SCREEN.attestation}
                </label>
                {showErrors && needAttest ? <FieldError id={`${ids.attest}-error`}>{REVIEW_SCREEN.attestationRequired}</FieldError> : null}
              </div>
            ) : null}
            <div>
              <Button type="submit" variant="primary" disabled={disabled}>
                {REVIEW_SCREEN.submitDecision}
              </Button>
            </div>
          </form>
        ) : null}
      </div>
    </Panel>
  );
}

type PublishPanelProps = {
  unitId: string;
  /** Why publishing is not possible yet, or null when the viewer can publish now. */
  blocked: string | null;
  done: boolean;
  readOnly: boolean;
  /** Spec 7.13: a pending document change this version may not reflect. Shows the confirmation checkbox. */
  confirmSourceChange?: { label: string; help: string; publishHelp: string } | null;
};

/**
 * Spec 7.8: once every required approval is in, the final approver publishes. With a pending document change the
 * approver may confirm the version reflects it, which clears the stale flag (audited).
 */
export function PublishPanel({ unitId, blocked, done, readOnly, confirmSourceChange }: PublishPanelProps) {
  const { run, busy, message } = useAction();
  const [confirmed, setConfirmed] = useState(false);
  const ids = { confirm: useId(), help: useId() };
  return (
    <Panel title={REVIEW_SCREEN.publishTitle} id="publish">
      <div className="flex flex-col gap-3">
        {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
        {done ? (
          message ? null : <p className="text-body text-ink-secondary">{REVIEW_SCREEN.alreadyPublished}</p>
        ) : blocked ? (
          <p className="text-body text-ink-secondary" data-testid="publish-blocked">
            {blocked}
          </p>
        ) : (
          <>
            <p className="text-body text-ink-secondary" data-testid="publish-help">
              {confirmSourceChange ? confirmSourceChange.publishHelp : REVIEW_SCREEN.publishHelp}
            </p>
            {confirmSourceChange ? (
              <div className="flex flex-col gap-1" data-testid="confirm-source-change">
                <label htmlFor={ids.confirm} className="flex cursor-pointer items-start gap-2 text-body text-ink">
                  <input
                    id={ids.confirm}
                    type="checkbox"
                    checked={confirmed}
                    disabled={readOnly || busy}
                    aria-describedby={ids.help}
                    onChange={(e) => setConfirmed(e.target.checked)}
                    className="mt-1 size-4 accent-brand-700"
                  />
                  {confirmSourceChange.label}
                </label>
                <p id={ids.help} className="pl-6 text-dense text-ink-secondary">
                  {confirmSourceChange.help}
                </p>
              </div>
            ) : null}
            <div>
              <Button
                variant="primary"
                disabled={readOnly || busy}
                onClick={() =>
                  void run(
                    `/api/internal/units/${encodeURIComponent(unitId)}/publish`,
                    confirmSourceChange && confirmed ? { confirmSourceChange: true } : {},
                    REVIEW_SCREEN.published,
                  )
                }
              >
                {REVIEW_SCREEN.publish}
              </Button>
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}

type PairUnit = { id: string; title: string };

export type MergePanelProps = {
  unit: PairUnit;
  other: PairUnit;
  recommendedId: string;
  isScript: boolean;
  /** Conflicting facts: the merge must keep this unit (set once the conflict is resolved). */
  mustKeepId: string | null;
  allowed: boolean;
  readOnly: boolean;
};

/** Spec 7.6 merge decision for a flagged duplicate pair. For scripts, Legal chooses the canonical text. */
export function MergePanel({ unit, other, recommendedId, isScript, mustKeepId, allowed, readOnly }: MergePanelProps) {
  const { run, busy, message } = useAction();
  const [keep, setKeep] = useState(mustKeepId ?? recommendedId);
  const [rationale, setRationale] = useState("");
  const [showErrors, setShowErrors] = useState(false);
  const ids = { rationale: useId() };
  const needRationale = keep !== recommendedId && !rationale.trim();
  const disabled = readOnly || !allowed || busy;

  return (
    <Panel title={REVIEW_SCREEN.mergeTitle} id="merge">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (needRationale) {
            setShowErrors(true);
            return;
          }
          const retired = keep === unit.id ? other.id : unit.id;
          void run(
            "/api/internal/merge",
            { canonicalId: keep, retiredId: retired, ...(rationale.trim() ? { rationale: rationale.trim() } : {}) },
            REVIEW_SCREEN.merged,
          );
        }}
      >
        <p className="text-body text-ink-secondary">{REVIEW_SCREEN.mergeIntro}</p>
        {isScript ? <p className="text-dense text-ink-secondary">{REVIEW_SCREEN.mergeScriptNote}</p> : null}
        {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
        {!allowed ? <Notice>{REVIEW_SCREEN.mergeNotAllowed}</Notice> : null}
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-body font-semibold text-ink">{REVIEW_SCREEN.mergeKeepLegend}</legend>
          {[unit, other].map((u) => (
            <label key={u.id} className={cn(radioRow, mustKeepId && mustKeepId !== u.id && "opacity-60")}>
              <input
                type="radio"
                name="canonical"
                value={u.id}
                checked={keep === u.id}
                disabled={disabled || (mustKeepId !== null && mustKeepId !== u.id)}
                onChange={() => setKeep(u.id)}
                className={radioInput}
              />
              <span className="flex-1">{u.title}</span>
              {u.id === recommendedId ? (
                <span className="inline-flex h-6 items-center rounded-md border border-line bg-surface px-2 text-caption font-semibold text-ink-secondary">
                  {REVIEW_SCREEN.mergeRecommended}
                </span>
              ) : null}
            </label>
          ))}
        </fieldset>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={ids.rationale} className="text-body font-semibold text-ink">
            {REVIEW_SCREEN.mergeRationale}
          </label>
          <textarea
            id={ids.rationale}
            value={rationale}
            rows={2}
            maxLength={1000}
            disabled={disabled}
            aria-describedby={`${ids.rationale}-help`}
            onChange={(e) => setRationale(e.target.value)}
            className={`${textareaClass} min-h-16`}
          />
          <p id={`${ids.rationale}-help`} className="text-dense text-ink-muted">
            {REVIEW_SCREEN.mergeRationaleHelp}
          </p>
          {showErrors && needRationale ? <FieldError>{REVIEW_SCREEN.mergeRationaleRequired}</FieldError> : null}
        </div>
        <div>
          <Button type="submit" variant="secondary" disabled={disabled}>
            {REVIEW_SCREEN.merge}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

type ConflictPanelProps = {
  unit: PairUnit;
  other: PairUnit;
  allowed: boolean;
  readOnly: boolean;
};

/** Spec 7.6: conflicting facts block publishing until Legal or Clinical chooses the authoritative unit. */
export function ConflictPanel({ unit, other, allowed, readOnly }: ConflictPanelProps) {
  const { run, busy, message } = useAction();
  const [choice, setChoice] = useState(unit.id);
  const [rationale, setRationale] = useState("");
  const [showErrors, setShowErrors] = useState(false);
  const ids = { rationale: useId() };
  const disabled = readOnly || !allowed || busy;
  const missing = !rationale.trim();
  return (
    <Panel title={REVIEW_SCREEN.conflictTitle} id="conflict">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (missing) {
            setShowErrors(true);
            return;
          }
          void run(
            "/api/internal/conflicts/resolve",
            { unitId: unit.id, otherUnitId: other.id, authoritativeUnitId: choice, rationale: rationale.trim() },
            REVIEW_SCREEN.resolved,
          );
        }}
      >
        <p className="text-body text-ink-secondary">{REVIEW_SCREEN.conflictIntro}</p>
        {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
        {!allowed ? <Notice>{REVIEW_SCREEN.conflictNotAllowed}</Notice> : null}
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-body font-semibold text-ink">{REVIEW_SCREEN.conflictLegend}</legend>
          {[unit, other].map((u) => (
            <label key={u.id} className={radioRow}>
              <input
                type="radio"
                name="authoritative"
                value={u.id}
                checked={choice === u.id}
                disabled={disabled}
                onChange={() => setChoice(u.id)}
                className={radioInput}
              />
              {u.title}
            </label>
          ))}
        </fieldset>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={ids.rationale} className="text-body font-semibold text-ink">
            {REVIEW_SCREEN.conflictRationale}
          </label>
          <textarea
            id={ids.rationale}
            value={rationale}
            rows={2}
            maxLength={1000}
            disabled={disabled}
            onChange={(e) => setRationale(e.target.value)}
            className={`${textareaClass} min-h-16`}
          />
          {showErrors && missing ? <FieldError>{REVIEW_SCREEN.conflictRationaleRequired}</FieldError> : null}
        </div>
        <div>
          <Button type="submit" variant="secondary" disabled={disabled}>
            {REVIEW_SCREEN.resolve}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

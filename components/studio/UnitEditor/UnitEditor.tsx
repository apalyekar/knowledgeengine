"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { EDITOR, STUDIO_COMMON, TYPE_LABELS } from "@/lib/copy/studio";
import type { UnitBody } from "@/lib/domain/schemas";
import type { UnitDetail } from "@/lib/studio/data";
import type { UnitReviewView } from "@/lib/studio/reviewView";
import { MAX_UNIT_TITLE_CHARS, TITLE_COUNT_FROM } from "@/lib/studio/limits";
import { Field, describedBy, inputClass, textareaClass } from "../fields";
import { Notice, ShowcaseNote } from "../Notice";
import { postJson } from "../postJson";
import { businessDateOf, formatBusinessDate } from "@/lib/settings/businessDate";
import { Panel } from "../Panel";
import { ReviewPill } from "../UnitBadge";
import { MergePanel, type MergePanelProps } from "../ReviewActions";
import { ArticleEditor } from "./ArticleEditor";
import { IntentEditor, type IntentOption } from "./IntentEditor";
import { ScriptEditor } from "./ScriptEditor";
import { SidePanel } from "./SidePanel";
import { TaskEditor } from "./TaskEditor";

export type UnitEditorProps = {
  detail: UnitDetail;
  /** The signed in role may edit drafts (Author) and this is not the shared showcase. */
  canEdit: boolean;
  canRunChecks: boolean;
  canSubmit: boolean;
  /** The shared showcase: every write control is disabled. */
  readOnly: boolean;
  reviewHref?: string;
  /** The workspace intent taxonomy, for the intent tag editor. */
  intentOptions: IntentOption[];
  /** A merge decision for a flagged duplicate pair, shown where the Author works (spec 6.1). */
  merge?: MergePanelProps | null;
  /** Review and expiry dates that apply, the workspace rule for this type, and the Renew date. */
  review: UnitReviewView;
};

type Message = { tone: "success" | "danger"; text: string } | null;

const SUBMITTABLE = new Set(["draft", "changes_requested"]);

/** Spec 7.7 and 8.3: type specific editor on the left, side panel on the right. */
export function UnitEditor(props: UnitEditorProps) {
  const { detail, readOnly, reviewHref, merge } = props;
  const [message, setMessage] = useState<Message>(null);
  const unit = detail.unit;
  return (
    <div className="flex flex-col gap-4">
      {readOnly ? <ShowcaseNote /> : null}
      {message ? (
        <Notice tone={message.tone} className="self-stretch">
          {message.text}
        </Notice>
      ) : null}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
        <EditorForm key={`${unit.version}:${unit.updatedAt}`} {...props} onMessage={setMessage} />
        <div className="flex min-w-0 flex-col gap-4">
          {merge ? <MergePanel {...merge} /> : null}
          <SidePanel detail={detail} reviewHref={merge ? "#merge" : reviewHref} showIntents={false} />
        </div>
      </div>
    </div>
  );
}

function EditorForm({
  detail,
  canEdit,
  canRunChecks,
  canSubmit,
  readOnly,
  intentOptions,
  review,
  onMessage,
}: UnitEditorProps & { onMessage: (m: Message) => void }) {
  const router = useRouter();
  const unit = detail.unit;
  const [title, setTitle] = useState(unit.title);
  const [summary, setSummary] = useState(unit.summary);
  const [body, setBody] = useState<UnitBody>(unit.body);
  const [intentIds, setIntentIds] = useState<string[]>(unit.intentIds);
  const [changeSummary, setChangeSummary] = useState("");
  // Review and expiry dates are calendar dates in the business time zone (decision log 2026-12-01).
  const savedReviewBy = businessDateOf(unit.reviewBy);
  const [reviewBy, setReviewBy] = useState(savedReviewBy);
  const savedExpiresAt = unit.expiresAt ? businessDateOf(unit.expiresAt) : "";
  const [expiresAt, setExpiresAt] = useState(savedExpiresAt);
  const [busy, setBusy] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const ids = { title: useId(), summary: useId(), change: useId(), reason: useId(), reviewBy: useId(), expiresAt: useId(), renew: useId() };

  const retired = unit.status === "retired";
  const editable = canEdit && !readOnly && !retired;
  const verbatimEditable = editable && SUBMITTABLE.has(unit.status);
  const intentsChanged = JSON.stringify(intentIds) !== JSON.stringify(unit.intentIds);
  const reviewByChanged = reviewBy !== savedReviewBy && reviewBy !== "";
  const expiresAtChanged = expiresAt !== savedExpiresAt;
  const dirty =
    intentsChanged ||
    reviewByChanged ||
    expiresAtChanged ||
    JSON.stringify({ title, summary, body }) !== JSON.stringify({ title: unit.title, summary: unit.summary, body: unit.body });
  const failing = detail.checks.some((c) => c.status === "fail");
  const working = busy || refreshing;

  let submitReason: string | null = null;
  if (dirty) submitReason = EDITOR.submitReasons.unsaved;
  else if (!SUBMITTABLE.has(unit.status)) submitReason = EDITOR.submitReasons.status;
  else if (!detail.checkRun) submitReason = EDITOR.submitReasons.noChecks;
  else if (failing) submitReason = EDITOR.submitReasons.failing;

  const act = async (url: string, payload: unknown, success: string) => {
    setBusy(true);
    onMessage(null);
    const error = await postJson(url, payload);
    setBusy(false);
    if (error) {
      onMessage({ tone: "danger", text: error });
      return;
    }
    onMessage({ tone: "success", text: success });
    startRefresh(() => router.refresh());
  };
  const base = `/api/internal/units/${encodeURIComponent(unit.id)}`;

  const save = () =>
    act(
      `${base}/edit`,
      {
        ...(title !== unit.title ? { title } : {}),
        ...(summary !== unit.summary ? { summary } : {}),
        ...(JSON.stringify(body) !== JSON.stringify(unit.body) ? { body } : {}),
        ...(intentsChanged ? { intentIds } : {}),
        ...(reviewByChanged ? { reviewBy } : {}),
        ...(expiresAtChanged ? { expiresAt: expiresAt === "" ? null : expiresAt } : {}),
        ...(changeSummary.trim() ? { changeSummary: changeSummary.trim() } : {}),
      },
      EDITOR.saved,
    );

  return (
    <Panel title={TYPE_LABELS[unit.type]} className="min-w-0" headingLevel={2} id="editor">
      <form
        className="flex flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (editable && dirty && !working) void save();
        }}
      >
        {!canEdit && !readOnly ? <Notice>{EDITOR.readOnly}</Notice> : null}
        {retired ? <Notice>{EDITOR.retiredNote}</Notice> : null}
        <Field
          id={ids.title}
          label={EDITOR.titleLabel}
          srOnlyLabel
          help={editable && title.length >= TITLE_COUNT_FROM ? EDITOR.titleCount(title.length, MAX_UNIT_TITLE_CHARS) : undefined}
        >
          <input
            id={ids.title}
            value={title}
            readOnly={!editable}
            maxLength={MAX_UNIT_TITLE_CHARS}
            aria-describedby={describedBy(ids.title, { help: editable && title.length >= TITLE_COUNT_FROM })}
            onChange={(e) => setTitle(e.target.value)}
            className={`${inputClass} text-lead font-semibold`}
          />
        </Field>
        <Field id={ids.summary} label={EDITOR.summaryLabel}>
          <textarea
            id={ids.summary}
            value={summary}
            readOnly={!editable}
            rows={2}
            maxLength={2000}
            onChange={(e) => setSummary(e.target.value)}
            className={`${textareaClass} min-h-16`}
          />
        </Field>

        {body.type === "article" ? (
          <ArticleEditor body={body} onChange={setBody} readOnly={!editable} />
        ) : body.type === "task" ? (
          <TaskEditor body={body} onChange={setBody} readOnly={!editable} />
        ) : (
          <ScriptEditor
            body={body}
            onChange={setBody}
            readOnly={!editable}
            verbatimEditable={verbatimEditable}
            canStartDraft={editable && !verbatimEditable}
            resetLines={() =>
              setBody((b) => (b.type === "script" && unit.body.type === "script" ? { ...b, lines: unit.body.lines } : b))
            }
            status={unit.status}
            approvers={detail.stages.map((s) => EDITOR.approverNames[s])}
            publishedVersion={unit.published?.version ?? null}
          />
        )}

        <IntentEditor value={intentIds} options={intentOptions} onChange={setIntentIds} readOnly={!editable} />

        <Field id={ids.reviewBy} label={EDITOR.reviewByLabel} help={editable ? EDITOR.reviewByHelp : undefined}>
          <input
            id={ids.reviewBy}
            type="date"
            value={reviewBy}
            readOnly={!editable}
            aria-describedby={describedBy(ids.reviewBy, { help: editable })}
            onChange={(e) => setReviewBy(e.target.value)}
            className={`${inputClass} max-w-48`}
          />
        </Field>

        <Field id={ids.expiresAt} label={EDITOR.expiresLabel} help={editable ? EDITOR.expiresHelp : undefined}>
          <input
            id={ids.expiresAt}
            type="date"
            value={expiresAt}
            readOnly={!editable}
            aria-describedby={describedBy(ids.expiresAt, { help: editable })}
            onChange={(e) => setExpiresAt(e.target.value)}
            className={`${inputClass} max-w-48`}
          />
        </Field>

        <ReviewSummary
          review={review}
          renew={
            editable && !retired
              ? {
                  id: ids.renew,
                  disabled: dirty || working || review.suggestedReviewBy === null,
                  onRenew: () =>
                    review.suggestedReviewBy
                      ? void act(`${base}/edit`, { reviewBy: businessDateOf(review.suggestedReviewBy), changeSummary: EDITOR.renewSummary }, EDITOR.renewed)
                      : undefined,
                }
              : null
          }
        />

        {editable ? (
          <Field id={ids.change} label={EDITOR.changeSummaryLabel} help={EDITOR.changeSummaryHelp}>
            <input
              id={ids.change}
              value={changeSummary}
              maxLength={500}
              aria-describedby={describedBy(ids.change, { help: true })}
              onChange={(e) => setChangeSummary(e.target.value)}
              className={inputClass}
            />
          </Field>
        ) : null}

        {(editable || (canRunChecks && !readOnly) || (canSubmit && !readOnly)) && !retired ? (
          <div className="flex flex-col gap-2 border-t border-line pt-4">
            <div className="flex flex-wrap items-center gap-3">
              {editable ? (
                <Button type="submit" variant="secondary" disabled={!dirty || working}>
                  {busy ? STUDIO_COMMON.saving : EDITOR.save}
                </Button>
              ) : null}
              {canRunChecks && !readOnly ? (
                <Button
                  variant="secondary"
                  disabled={working || dirty}
                  onClick={() => void act(`${base}/checks`, {}, EDITOR.checksRan)}
                >
                  {EDITOR.runChecks}
                </Button>
              ) : null}
              {canSubmit && !readOnly ? (
                <Button
                  variant="primary"
                  disabled={Boolean(submitReason) || working}
                  aria-describedby={submitReason ? ids.reason : undefined}
                  onClick={() => void act(`${base}/submit`, {}, EDITOR.submitted)}
                >
                  {EDITOR.submit}
                </Button>
              ) : null}
            </div>
            {canSubmit && !readOnly && submitReason ? (
              <p id={ids.reason} className="text-dense text-ink-secondary" data-testid="submit-reason">
                {submitReason}
              </p>
            ) : null}
          </div>
        ) : null}
      </form>
    </Panel>
  );
}

/** The dates that apply, the workspace rule for this type, and Renew (decision log 2026-12-01). */
function ReviewSummary({
  review,
  renew,
}: {
  review: UnitReviewView;
  renew: { id: string; disabled: boolean; onRenew: () => void } | null;
}) {
  const policy = review.exempt
    ? EDITOR.reviewPolicy.exempt
    : review.overdueAction === "offline_after_grace"
      ? EDITOR.reviewPolicy.offline(review.graceDays)
      : EDITOR.reviewPolicy.flag;
  return (
    <section aria-labelledby={`${renew?.id ?? "review"}-title`} data-testid="review-summary" className="flex flex-col gap-2 rounded-md bg-canvas p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`${renew?.id ?? "review"}-title`} className="text-body font-semibold text-ink">
          {EDITOR.reviewTitle}
        </h3>
        <ReviewPill status={review.status} showCurrent />
      </div>
      <p className="text-dense text-ink-secondary">
        {EDITOR.reviewApplies} <time dateTime={review.reviewBy}>{formatBusinessDate(review.reviewBy)}</time>
        {review.expiresAt ? (
          <>
            {" "}
            {EDITOR.expiryApplies} <time dateTime={review.expiresAt}>{formatBusinessDate(review.expiresAt)}</time>
          </>
        ) : null}
      </p>
      {review.pendingReviewBy ? (
        <p className="text-dense text-ink-secondary" data-testid="review-pending">
          {EDITOR.pendingReview} <time dateTime={review.pendingReviewBy}>{formatBusinessDate(review.pendingReviewBy)}</time>
        </p>
      ) : null}
      <p className="text-dense text-ink-secondary" data-testid="review-policy">
        {policy} {review.exempt ? null : EDITOR.reviewPolicy.expiry}
      </p>
      {review.offlineFrom && review.status !== "offline_review" && review.status !== "offline_expired" ? (
        <p className="text-dense text-ink-secondary">
          {EDITOR.stopsServing} <time dateTime={review.offlineFrom}>{formatBusinessDate(review.offlineFrom)}</time>
        </p>
      ) : null}
      {renew ? (
        <div className="flex flex-col gap-1">
          <Button variant="secondary" className="self-start" disabled={renew.disabled} aria-describedby={`${renew.id}-help`} onClick={renew.onRenew}>
            {EDITOR.renew}
          </Button>
          <p id={`${renew.id}-help`} className="text-dense text-ink-muted">
            {review.suggestedReviewBy === null ? EDITOR.renewBlocked : EDITOR.renewHelp(review.periodMonths)}
          </p>
        </div>
      ) : null}
    </section>
  );
}

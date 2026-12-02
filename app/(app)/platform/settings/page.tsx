import type { Metadata } from "next";
import { Suspense } from "react";
import { AnswerDisplayForm } from "@/components/platform/AnswerDisplayForm";
import { ReviewSettingsForm } from "@/components/platform/ReviewSettingsForm";
import { SettingsDemoActions } from "@/components/platform/SettingsDemoActions";
import { ThresholdsForm } from "@/components/platform/ThresholdsForm";
import { PageHeader } from "@/components/shell/PageHeader";
import { Notice } from "@/components/studio/Notice";
import { Panel, PanelSkeleton } from "@/components/studio/Panel";
import { requirePageAccess } from "@/lib/auth/page";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import { NAV } from "@/lib/copy/shell";
import { getAnswerDisplay } from "@/lib/settings/displaySettings";
import { getReviewSettings } from "@/lib/settings/reviewSettings";
import { getSavedThresholds } from "@/lib/settings/thresholds";
import { getCurrentWorkspace } from "@/lib/workspace/current";

const C = PLATFORM_COPY.settings;

export const metadata: Metadata = { title: C.title };

async function SettingsScreen() {
  // Spec 6.1 and 7.18: thresholds and Reset demo are Admin actions. The proxy also sends other roles home.
  await requirePageAccess(["resetWorkspace", "editThresholds", "editSettings"]);
  const { wsId, showcase } = await getCurrentWorkspace();
  const [thresholds, review, display] = await Promise.all([getSavedThresholds(wsId), getReviewSettings(wsId), getAnswerDisplay(wsId)]);
  return (
    <div className="flex flex-col gap-6">
      {showcase ? <Notice>{PLATFORM_COPY.showcaseNote}</Notice> : null}
      <Panel title={C.thresholdsTitle} id="settings-thresholds">
        <ThresholdsForm initial={thresholds} readOnly={showcase} />
      </Panel>
      <Panel title={PLATFORM_COPY.review.title} id="settings-review">
        <ReviewSettingsForm initial={review} readOnly={showcase} />
      </Panel>
      <Panel title={PLATFORM_COPY.answerDisplay.title} id="settings-member-chat">
        <AnswerDisplayForm initial={display} readOnly={showcase} />
      </Panel>
      <Panel title={C.demoTitle} id="settings-demo">
        <SettingsDemoActions readOnly={showcase} />
      </Panel>
    </div>
  );
}

/** Spec 7.18 and 8.10: the audited thresholds editor, Reset demo and Skip to published. */
export default function SettingsPage() {
  return (
    <>
      <PageHeader title={C.title} description={C.description} breadcrumb={[{ label: NAV.groups.platform }, { label: NAV.items.settings }]} />
      <Suspense fallback={<PanelSkeleton rows={2} />}>
        <SettingsScreen />
      </Suspense>
    </>
  );
}

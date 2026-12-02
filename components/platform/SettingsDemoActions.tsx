"use client";

import { useRouter } from "next/navigation";
import { PLATFORM_COPY, SKIP_COPY } from "@/lib/copy/platform";
import { ConfirmAction } from "./ConfirmAction";

const C = PLATFORM_COPY.settings;

/** Reset demo and Skip to published on the Settings screen. Both replace the workspace's data, so both confirm. */
export function SettingsDemoActions({ readOnly }: { readOnly: boolean }) {
  const router = useRouter();
  const refresh = () => router.refresh();
  return (
    <div className="flex flex-col gap-6">
      <ConfirmAction
        label={C.resetLabel}
        help={C.resetHelp}
        confirmLabel={C.resetConfirm}
        cancelLabel={C.cancel}
        workingLabel={C.resetting}
        doneMessage={C.resetDone}
        url="/api/internal/workspace/reset"
        variant="destructive"
        disabled={readOnly}
        onDone={refresh}
        testId="reset-demo"
      />
      <ConfirmAction
        label={SKIP_COPY.label}
        help={SKIP_COPY.help}
        confirmLabel={SKIP_COPY.confirm}
        cancelLabel={SKIP_COPY.cancel}
        workingLabel={SKIP_COPY.working}
        doneMessage={SKIP_COPY.done}
        url="/api/internal/workspace/skip"
        disabled={readOnly}
        onDone={refresh}
        testId="settings-skip"
      />
    </div>
  );
}

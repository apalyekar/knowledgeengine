import { PLATFORM_COPY } from "@/lib/copy/platform";

/**
 * A readable name for an audit action: "unit_submitted" reads "Unit submitted". Actions a plain reading would
 * get wrong have their own label. New actions read sensibly without a code change.
 */
export function actionLabel(action: string): string {
  const own = PLATFORM_COPY.audit.actionLabels[action];
  if (own) return own;
  const words = action.split("_").filter(Boolean).join(" ");
  return words ? words[0].toUpperCase() + words.slice(1) : action;
}

/** A channel's display name: "member" reads "Member chat". */
export const channelLabel = (channel: string): string => PLATFORM_COPY.traces.channels[channel] ?? channel;

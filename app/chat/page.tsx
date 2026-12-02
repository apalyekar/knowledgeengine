import type { Metadata, Viewport } from "next";
import { MemberChat } from "@/components/answer/MemberChat";
import { exampleQuestions } from "@/lib/answer/examples";
import { currentResponseSeconds } from "@/lib/obs/responseTime";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { MEMBER_COPY } from "@/lib/copy/channels";

export const metadata: Metadata = { title: MEMBER_COPY.title };

/**
 * The on screen keyboard resizes the page (where the browser supports it), so the question box at the bottom
 * stays above the keyboard instead of behind it.
 */
export const viewport: Viewport = { width: "device-width", initialScale: 1, interactiveWidget: "resizes-content" };

/**
 * Spec 7.12 and 8.8 member chat. The layout checks the session and the member chat permission. The example
 * questions are built here, on the server, from the workspace's approved content.
 */
export default async function ChatPage() {
  const { wsId } = await getCurrentWorkspace();
  const [examples, responseSeconds] = await Promise.all([exampleQuestions(wsId, "member"), currentResponseSeconds(wsId)]);
  return <MemberChat examples={examples} responseSeconds={responseSeconds} />;
}

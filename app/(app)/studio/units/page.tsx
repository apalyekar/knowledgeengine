import { redirect } from "next/navigation";

/** The Knowledge library is the single list of knowledge (owner decision 2026-11-30); editors open from there. */
export default function UnitsPage() {
  redirect("/studio/library");
}

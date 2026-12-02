import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { OctagonAlert } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { LogoMark } from "@/components/shell/LogoMark";
import { SignInForm } from "@/components/shell/SignInForm";
import type { DemoUser } from "@/components/shell/UsernameCombobox";
import { signInMode } from "@/lib/auth/demoPassword";
import { PERSONAS } from "@/lib/auth/personas";
import { PRODUCT_NAME, ROLE_LABELS, SIGN_IN } from "@/lib/copy/shell";

export const metadata: Metadata = { title: SIGN_IN.pageTitle };

const ERROR_MESSAGES: Record<string, string> = {
  unknown: SIGN_IN.errors.unknown,
  credentials: SIGN_IN.errors.credentials,
  rate: SIGN_IN.errors.rate,
  expired: SIGN_IN.errors.expired,
  origin: SIGN_IN.errors.origin,
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function SignInMessage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const key = typeof params.error === "string" ? params.error : typeof params.reason === "string" ? params.reason : "";
  const message = ERROR_MESSAGES[key];
  if (!message) return null;
  return (
    <p id="signin-message" role="alert" className="mt-2 flex items-start gap-2 text-dense text-danger">
      <OctagonAlert {...ICON_INLINE} className="mt-px shrink-0" />
      {message}
    </p>
  );
}

/** The demo users for the username list: name and role in plain words, filled in as the username. */
const DEMO_USERS: DemoUser[] = PERSONAS.map((p) => ({ id: p.id, username: p.username, name: p.name, roleLabel: ROLE_LABELS[p.role] }));

/** Reads the password setting per request, never at build time, so the deploy's DEMO_PASSWORD decides. */
async function SignInFormForRequest({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const { passwordRequired } = signInMode();
  return (
    <SignInForm
      users={DEMO_USERS}
      passwordRequired={passwordRequired}
      message={
        <Suspense fallback={null}>
          <SignInMessage searchParams={searchParams} />
        </Suspense>
      }
    />
  );
}

export default function SignInPage({ searchParams }: PageProps<"/signin">) {
  return (
    <main id="main" tabIndex={-1} className="flex flex-1 items-start outline-none justify-center px-4 py-10 sm:py-16">
      <div className="w-full max-w-170">
        <div className="rounded-lg border border-line bg-surface p-6 sm:p-10">
          <div className="flex items-center gap-3">
            <LogoMark size={32} />
            <span className="text-section font-semibold text-ink">{PRODUCT_NAME}</span>
          </div>
          <h1 className="mt-8 text-display font-semibold text-ink">{SIGN_IN.heading}</h1>
          <p className="mt-1 text-lead text-ink-secondary">{SIGN_IN.subheading}</p>

          {/* No fallback form: a second copy while streaming would duplicate ids and the quick buttons. */}
          <Suspense fallback={<div aria-busy="true" className="mt-8 h-96" />}>
            <SignInFormForRequest searchParams={searchParams} />
          </Suspense>
        </div>
        <p className="mt-4 text-center text-dense text-ink-secondary">{SIGN_IN.notice}</p>
      </div>
    </main>
  );
}

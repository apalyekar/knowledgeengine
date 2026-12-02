"use client";

import { useRef, useState, type ReactNode } from "react";
import { useHydrated } from "@/components/useHydrated";
import { ArrowRight, Info } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { UsernameCombobox, type DemoUser } from "@/components/shell/UsernameCombobox";
import { Button } from "@/components/ui/button";
import { SIGN_IN } from "@/lib/copy/shell";

const inputClass =
  "h-10 w-full rounded-md border border-line-strong bg-surface px-3 text-body text-ink placeholder:text-ink-muted hover:border-ink-muted focus-visible:border-brand-700 focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-brand-700";

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  } catch {
    return "";
  }
}

function initials(name: string): string {
  return name
    .replace(/^Dr\.\s+/, "")
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

/**
 * The sign in form: username (typed or chosen from the list), the shared demo password when one is configured,
 * and the persona quick buttons. A quick button fills the username; without a password typed it moves to the
 * password field instead of signing in. The server checks the password for every way in, so nothing here can
 * skip it. Quick buttons skip browser validation, so a click before the page finishes loading still reaches the
 * server, which answers with the calm message.
 */
export function SignInForm({
  users,
  passwordRequired,
  message,
}: {
  users: DemoUser[];
  passwordRequired: boolean;
  /** The server message from a previous attempt, if any. */
  message?: ReactNode;
}) {
  const [username, setUsername] = useState("");
  const [hint, setHint] = useState("");
  const passwordRef = useRef<HTMLInputElement>(null);
  const hydrated = useHydrated();
  const describedBy = ["username-help", "signin-message"].join(" ");

  return (
    <form method="post" action="/api/internal/session" className="mt-8" data-testid="signin-form" data-ready={hydrated ? "true" : "false"}>
      {/* The browser's time zone, for the owner's visitor log. Filled in once the page runs in the browser. */}
      <input type="hidden" name="tz" value={hydrated ? browserTimeZone() : ""} />
      <label htmlFor="username" className="block text-body font-semibold text-ink">
        {SIGN_IN.usernameLabel}
      </label>
      <div className="mt-1.5">
        <UsernameCombobox users={users} describedBy={describedBy} value={username} onValueChange={setUsername} />
      </div>
      <p id="username-help" className="mt-1.5 text-dense text-ink-muted">
        {SIGN_IN.usernameHelp}
      </p>

      {passwordRequired ? (
        <div className="mt-5">
          <label htmlFor="password" className="block text-body font-semibold text-ink">
            {SIGN_IN.passwordLabel}
          </label>
          <input
            ref={passwordRef}
            id="password"
            name="password"
            type="password"
            required
            autoComplete="current-password"
            aria-describedby="password-help signin-message quick-hint"
            className={`${inputClass} mt-1.5`}
            onChange={() => setHint("")}
          />
          <p id="password-help" className="mt-1.5 text-dense text-ink-muted">
            {SIGN_IN.passwordHelp}
          </p>
        </div>
      ) : (
        <p role="note" className="mt-5 flex items-start gap-2 rounded-md bg-canvas px-3 py-2 text-dense text-ink-secondary" data-testid="dev-no-password">
          <Info {...ICON_INLINE} className="mt-0.5 shrink-0" />
          {SIGN_IN.devNoPassword}
        </p>
      )}

      <div className="mt-5">
        <Button type="submit" className="h-10 w-full sm:w-auto">
          {SIGN_IN.continue}
        </Button>
      </div>
      {message}
      <p id="quick-hint" role="status" className="mt-2 text-dense text-ink-secondary empty:hidden">
        {hint}
      </p>

      <div className="mt-10 border-t border-line pt-8">
        <h2 className="text-lead font-semibold text-ink">{SIGN_IN.orChoose}</h2>
        <p className="mt-1 text-body text-ink-secondary">{SIGN_IN.chooseHint}</p>
        <ul className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {users.map((user) => (
            <li key={user.id}>
              <button
                type="submit"
                name="personaId"
                value={user.id}
                formNoValidate
                data-testid={`persona-${user.id}`}
                onClick={(e) => {
                  setUsername(user.username);
                  if (passwordRequired && !passwordRef.current?.value) {
                    e.preventDefault();
                    setHint(SIGN_IN.quickNeedsPassword(user.name));
                    passwordRef.current?.focus();
                  }
                }}
                className="group flex w-full items-center gap-3 rounded-lg border border-line bg-surface p-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
              >
                <span
                  aria-hidden="true"
                  className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-50 text-dense font-semibold text-brand-800"
                >
                  {initials(user.name)}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-body font-semibold text-ink">
                    <span className="sr-only">{SIGN_IN.continueAs} </span>
                    {user.name}
                  </span>
                  <span className="text-dense text-ink-secondary">{user.roleLabel}</span>
                </span>
                <ArrowRight {...ICON_INLINE} className="shrink-0 text-ink-muted transition-colors group-hover:text-brand-700" />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </form>
  );
}

"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { SIGN_IN } from "@/lib/copy/shell";
import { cn } from "@/lib/utils";

export type DemoUser = { id: string; username: string; name: string; roleLabel: string };

const inputClass =
  "h-10 w-full rounded-md border border-line-strong bg-surface pl-3 pr-11 text-body text-ink placeholder:text-ink-muted hover:border-ink-muted focus-visible:border-brand-700 focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-brand-700";

const matches = (u: DemoUser, query: string) => {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [u.username, u.name, u.roleLabel].some((field) => field.toLowerCase().includes(q));
};

/**
 * The username box with a list of demo users (ARIA editable combobox with list autocomplete). Typing filters the
 * list; the button opens the full list. Choosing a user fills the box with that username. The box still submits
 * whatever is typed, and the session route validates it against the persona list. Without JavaScript it is a
 * plain text box.
 */
export function UsernameCombobox({
  users,
  describedBy,
  value: controlledValue,
  onValueChange,
}: {
  users: DemoUser[];
  describedBy?: string;
  /** Controlled value, for a parent that also fills the box (the sign in quick buttons). */
  value?: string;
  onValueChange?: (value: string) => void;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [ownValue, setOwnValue] = useState("");
  const value = controlledValue ?? ownValue;
  const setValue = (next: string) => {
    if (controlledValue === undefined) setOwnValue(next);
    onValueChange?.(next);
  };
  const [open, setOpen] = useState(false);
  // When opened from the button, the list shows every user whatever is typed.
  const [showAll, setShowAll] = useState(false);
  const [active, setActive] = useState(-1);

  const visible = showAll ? users : users.filter((u) => matches(u, value));
  const activeUser = open && active >= 0 ? visible[active] : undefined;
  const optionId = (u: DemoUser) => `${id}-option-${u.id}`;

  function openList(all: boolean, highlight = -1) {
    setShowAll(all);
    setOpen(true);
    setActive(highlight);
  }

  function close() {
    setOpen(false);
    setActive(-1);
  }

  function choose(u: DemoUser) {
    setValue(u.username);
    close();
    inputRef.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const count = visible.length;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (!open) openList(false, e.altKey ? -1 : 0);
        else if (count) setActive((i) => (i + 1) % count);
        break;
      case "ArrowUp":
        e.preventDefault();
        if (!open) openList(false, count - 1);
        else if (count) setActive((i) => (i <= 0 ? count - 1 : i - 1));
        break;
      case "Enter":
        // Enter on a highlighted user fills the box; otherwise it submits the form as usual.
        if (activeUser) {
          e.preventDefault();
          choose(activeUser);
        }
        break;
      case "Escape":
        if (open) {
          e.preventDefault();
          close();
        }
        break;
      case "Home":
      case "End":
        if (open && count) {
          e.preventDefault();
          setActive(e.key === "Home" ? 0 : count - 1);
        }
        break;
    }
  }

  return (
    <div className="relative w-full">
      <input
        ref={inputRef}
        id="username"
        name="username"
        type="text"
        required
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={activeUser ? optionId(activeUser) : undefined}
        aria-describedby={describedBy}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          openList(false);
        }}
        onKeyDown={onKeyDown}
        onBlur={close}
        className={inputClass}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={SIGN_IN.showUsers}
        aria-expanded={open}
        aria-controls={listId}
        data-testid="show-demo-users"
        // Keep focus in the box, so the list stays open and keyboard use continues there.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (open) close();
          else openList(true);
          inputRef.current?.focus();
        }}
        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-md text-ink-secondary hover:text-ink"
      >
        <ChevronDown {...ICON_INLINE} className={cn("transition-transform", open && "rotate-180")} />
      </button>
      <ul
        id={listId}
        role="listbox"
        aria-label={SIGN_IN.usersListLabel}
        hidden={!open || visible.length === 0}
        className="absolute top-full right-0 left-0 z-20 mt-1 max-h-72 overflow-auto rounded-lg border border-line bg-surface p-1 shadow-float"
      >
        {visible.map((u, i) => (
          <li
            key={u.id}
            id={optionId(u)}
            role="option"
            aria-selected={i === active}
            data-testid={`demo-user-${u.id}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => choose(u)}
            onMouseMove={() => setActive(i)}
            className={cn("flex cursor-pointer flex-col rounded-md px-3 py-2", i === active && "bg-hover")}
          >
            <span className="text-body text-ink">{SIGN_IN.userOption(u.name, u.roleLabel)}</span>
            <span className="font-mono text-caption text-ink-secondary">{u.username}</span>
          </li>
        ))}
      </ul>
      {open && visible.length === 0 ? (
        <p className="absolute top-full right-0 left-0 z-20 mt-1 rounded-lg border border-line bg-surface px-3 py-2 text-dense text-ink-secondary shadow-float">
          {SIGN_IN.noMatches}
        </p>
      ) : null}
      <p role="status" className="sr-only">
        {open ? (visible.length ? SIGN_IN.matchCount(visible.length) : SIGN_IN.noMatches) : ""}
      </p>
    </div>
  );
}

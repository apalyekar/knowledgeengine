"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSyncExternalStore } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { NAV } from "@/lib/copy/shell";
import { activeNavHref, type NavGroup } from "@/lib/nav";
import { cn } from "@/lib/utils";
import { ICON_NAV, NAV_ICONS } from "./icons";

const STORAGE_KEY = "answer-engine:nav-collapsed";
const listeners = new Set<() => void>();

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeCollapsed(value: boolean) {
  try {
    window.localStorage.setItem(STORAGE_KEY, value ? "1" : "0");
  } catch {
    // Storage can be unavailable (private mode, blocked site data). The toggle still works for this page view.
  }
  memoryValue = value;
  listeners.forEach((listener) => listener());
}

let memoryValue: boolean | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      memoryValue = undefined;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function getSnapshot(): boolean {
  if (memoryValue === undefined) memoryValue = readCollapsed();
  return memoryValue;
}

const getServerSnapshot = () => false;

/** Spec 8.0 left navigation: 248 px, collapsible to a 64 px icon rail, grouped, items filtered by role. */
export function LeftNav({ groups }: { groups: readonly NavGroup[] }) {
  const pathname = usePathname();
  const collapsed = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const active = activeNavHref(pathname, groups);

  return (
    <aside
      data-collapsed={collapsed}
      className={cn(
        "sticky top-(--header-height) hidden h-[calc(100dvh-var(--header-height))] shrink-0 flex-col border-r border-line bg-surface md:flex",
        collapsed ? "w-(--nav-width-collapsed)" : "w-(--nav-width)",
      )}
    >
      <nav aria-label={NAV.label} className="flex-1 overflow-y-auto px-3 py-4">
        {groups.map((group, index) => (
          <div key={group.key} className={cn(index > 0 && "mt-5")}>
            {collapsed ? (
              index > 0 ? (
                <div aria-hidden="true" className="mx-2 mb-3 h-px bg-line" />
              ) : null
            ) : (
              <h2 className="mb-1 px-3 text-overline font-semibold text-ink-muted uppercase">{NAV.groups[group.key]}</h2>
            )}
            <ul className="flex flex-col gap-0.5" aria-label={collapsed ? NAV.groups[group.key] : undefined}>
              {group.items.map((item) => {
                const Icon = NAV_ICONS[item.icon];
                const isActive = item.href === active;
                const label = NAV.items[item.key];
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={isActive ? "page" : undefined}
                      aria-label={collapsed ? label : undefined}
                      title={collapsed ? label : undefined}
                      className={cn(
                        "relative flex h-9 items-center gap-3 rounded-md px-3 text-body",
                        collapsed && "justify-center px-0",
                        isActive
                          ? "bg-brand-50 font-semibold text-brand-800"
                          : "text-ink-secondary hover:bg-canvas hover:text-ink",
                      )}
                    >
                      {isActive ? (
                        <span aria-hidden="true" className="absolute top-1.5 bottom-1.5 left-0 w-0.75 rounded-full bg-brand-500" />
                      ) : null}
                      <Icon {...ICON_NAV} className={isActive ? "text-brand-800" : "text-ink-secondary"} />
                      {collapsed ? null : <span className="truncate">{label}</span>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
      <div className={cn("border-t border-line p-3", collapsed && "flex justify-center")}>
        <button
          type="button"
          onClick={() => writeCollapsed(!collapsed)}
          aria-label={collapsed ? NAV.expand : NAV.collapse}
          aria-expanded={!collapsed}
          title={collapsed ? NAV.expand : undefined}
          className={cn(
            "flex h-9 items-center gap-3 rounded-md px-3 text-body text-ink-secondary hover:bg-canvas hover:text-ink",
            collapsed ? "w-9 justify-center px-0" : "w-full",
          )}
        >
          {collapsed ? <PanelLeftOpen {...ICON_NAV} /> : <PanelLeftClose {...ICON_NAV} />}
          {collapsed ? null : <span>{NAV.collapse}</span>}
        </button>
      </div>
    </aside>
  );
}

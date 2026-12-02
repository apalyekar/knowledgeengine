"use client";

import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** Base UI menu restyled to the Knowledge Engine tokens. Floating layers are the only place shadows appear. */
const Menu = MenuPrimitive.Root;
const MenuTrigger = MenuPrimitive.Trigger;

function MenuContent({
  className,
  align = "end",
  sideOffset = 6,
  children,
  ...props
}: ComponentProps<typeof MenuPrimitive.Popup> & { align?: "start" | "center" | "end"; sideOffset?: number }) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner align={align} sideOffset={sideOffset} className="z-50 outline-none">
        <MenuPrimitive.Popup
          className={cn(
            "min-w-56 rounded-lg border border-line bg-surface p-1 text-body text-ink shadow-float outline-none",
            "origin-(--transform-origin) transition-[opacity,transform] duration-100 data-ending-style:scale-98 data-ending-style:opacity-0 data-starting-style:scale-98 data-starting-style:opacity-0",
            className,
          )}
          {...props}
        >
          {children}
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

const itemClass =
  "flex h-8 w-full cursor-default items-center gap-2 rounded-md px-2 text-left text-body text-ink outline-none select-none data-highlighted:bg-canvas [&_svg]:text-ink-secondary";

function MenuItem({ className, ...props }: ComponentProps<typeof MenuPrimitive.Item>) {
  return <MenuPrimitive.Item className={cn(itemClass, className)} {...props} />;
}

function MenuLinkItem({ className, ...props }: ComponentProps<typeof MenuPrimitive.LinkItem>) {
  return <MenuPrimitive.LinkItem className={cn(itemClass, className)} {...props} />;
}

function MenuSeparator({ className, ...props }: ComponentProps<typeof MenuPrimitive.Separator>) {
  return <MenuPrimitive.Separator className={cn("-mx-1 my-1 h-px bg-line", className)} {...props} />;
}

export { Menu, MenuContent, MenuItem, MenuLinkItem, MenuSeparator, MenuTrigger };

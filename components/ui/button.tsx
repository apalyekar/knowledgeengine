import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

/** Spec 8.0: primary (brand 700), secondary (white with border), ghost, destructive. One primary per view. */
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md border border-transparent font-semibold whitespace-nowrap transition-colors select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        primary: "bg-brand-700 text-white hover:bg-brand-800",
        secondary: "border-line-strong bg-surface text-ink hover:bg-hover",
        ghost: "text-ink-secondary hover:bg-canvas hover:text-ink",
        destructive: "bg-danger text-white hover:bg-danger-hover",
        link: "h-auto px-0 text-brand-700 underline-offset-4 hover:text-brand-800 hover:underline",
      },
      size: {
        default: "h-9 px-4 text-body",
        sm: "h-8 px-3 text-dense",
        lg: "h-11 px-5 text-lead",
        icon: "size-9",
        "icon-sm": "size-8",
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "primary",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return <ButtonPrimitive data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}

export { Button, buttonVariants };

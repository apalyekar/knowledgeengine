/** Skeleton matching the page header and first panel, shown while a screen loads (spec 8.0 loading). */
export function PageSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="h-4 w-32 animate-pulse rounded-md bg-line" />
        <div className="h-8 w-64 animate-pulse rounded-md bg-line" />
        <div className="h-5 w-96 max-w-full animate-pulse rounded-md bg-line" />
      </div>
      <div className="h-40 animate-pulse rounded-lg border border-line bg-surface" />
    </div>
  );
}

import { Loader2Icon } from "lucide-react";

export function FullPageLoader() {
  return (
    <div className="flex h-full items-center justify-center text-muted-foreground">
      <Loader2Icon className="size-5 animate-spin" aria-label="Loading" />
    </div>
  );
}

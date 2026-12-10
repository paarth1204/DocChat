"use client";

import { Suspense } from "react";
import { Workspace } from "@/components/Workspace";

export default function AppPage() {
  return (
    <Suspense fallback={<div className="flex h-full items-center justify-center text-sm text-stone-500">Loading…</div>}>
      <Workspace />
    </Suspense>
  );
}

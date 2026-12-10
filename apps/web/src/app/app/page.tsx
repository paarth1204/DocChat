"use client";

import { Suspense } from "react";
import { Workspace } from "@/components/Workspace";
import { FullPageLoader } from "@/components/FullPageLoader";

export default function AppPage() {
  return (
    <Suspense fallback={<FullPageLoader />}>
      <Workspace />
    </Suspense>
  );
}

"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";

export default function Home() {
  const router = useRouter();
  useEffect(() => {
    api("/auth/me")
      .then(() => router.replace("/app"))
      .catch(() => router.replace("/login"));
  }, [router]);
  return <div className="flex h-full items-center justify-center text-sm text-stone-500">Loading…</div>;
}

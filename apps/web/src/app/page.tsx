"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { FullPageLoader } from "@/components/FullPageLoader";

export default function Home() {
  const router = useRouter();
  useEffect(() => {
    api("/auth/me")
      .then(() => router.replace("/app"))
      .catch(() => router.replace("/login"));
  }, [router]);
  return <FullPageLoader />;
}

"use client";

import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import { Button, Modal } from "./Modal";

export function AccountDialog({ onClose, onDeleted }: { onClose: () => void; onDeleted: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Account" onClose={onClose}>
      <h3 className="text-sm font-semibold text-red-700">Delete account</h3>
      <p className="mt-1 text-sm text-stone-600">
        Permanently deletes your account, every document and file you uploaded, everything extracted from them, and all chats. This can’t be undone.
      </p>
      <form
        className="mt-4 space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await api("/auth/account", { method: "DELETE", json: { password } });
            onDeleted();
          } catch (err) {
            setError(err instanceof ApiError ? err.message : "Could not delete the account.");
            setBusy(false);
          }
        }}
      >
        <label className="block">
          <span className="text-sm text-stone-700">Confirm with your password</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 block w-full rounded-lg border border-stone-300 px-3 py-2 text-sm outline-none focus:border-red-500 focus:ring-2 focus:ring-red-100"
          />
        </label>
        {error && <p className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" disabled={!password || busy}>
            {busy ? "Deleting…" : "Delete everything"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

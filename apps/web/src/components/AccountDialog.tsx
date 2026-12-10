"use client";

import { useState } from "react";
import { Loader2Icon, TriangleAlertIcon } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function AccountDialog({ email, onClose, onDeleted }: { email?: string; onClose: () => void; onDeleted: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Account</DialogTitle>
          {email && <DialogDescription>Signed in as {email}</DialogDescription>}
        </DialogHeader>
        <form
          className="space-y-4 rounded-lg border border-destructive/30 bg-destructive/5 p-3"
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
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-destructive">
              <TriangleAlertIcon className="size-4" /> Delete account
            </h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Permanently deletes your account, every document and file you uploaded, everything extracted from them, and all chats. This can’t be undone.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="confirm-password">Confirm with your password</Label>
            <Input id="confirm-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="bg-destructive text-white hover:bg-destructive/90" disabled={!password || busy}>
              {busy && <Loader2Icon className="animate-spin" />}
              {busy ? "Deleting…" : "Delete everything"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

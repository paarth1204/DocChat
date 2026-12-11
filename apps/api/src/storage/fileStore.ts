import { mkdir, readFile, rm, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { del, get, head, put } from "@vercel/blob";
import { config, onVercel } from "../config.js";

/**
 * Original uploaded files. Keys are always `u/<userId>/<uuid>/<filename>` so ownership
 * can be checked from the key itself before any read.
 */
export interface FileStore {
  readonly mode: "local" | "blob";
  put(key: string, bytes: Buffer, mime: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** Size + mime for an object uploaded directly by the browser (blob mode). */
  stat(key: string): Promise<{ size: number; mime: string } | null>;
  delete(keys: string[]): Promise<void>;
}

export function userPrefix(userId: string): string {
  return `u/${userId}/`;
}

export function newFileKey(userId: string, filename: string): string {
  return `${userPrefix(userId)}${randomUUID()}/${safeName(filename)}`;
}

export function keyBelongsTo(key: string, userId: string): boolean {
  return key.startsWith(userPrefix(userId)) && !key.includes("..");
}

export function safeName(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? "file";
  return base.replace(/[^\w.\- ()]+/g, "_").slice(0, 120) || "file";
}

class LocalStore implements FileStore {
  readonly mode = "local" as const;
  private root = path.resolve(config.LOCAL_DATA_DIR, "files");
  private resolve(key: string) {
    const p = path.resolve(this.root, key);
    if (!p.startsWith(this.root + path.sep)) throw new Error("Invalid file key");
    return p;
  }
  async put(key: string, bytes: Buffer) {
    const p = this.resolve(key);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, bytes);
  }
  async get(key: string) {
    return readFile(this.resolve(key));
  }
  async stat(key: string) {
    try {
      const s = await stat(this.resolve(key));
      return { size: s.size, mime: "application/octet-stream" };
    } catch {
      return null;
    }
  }
  async delete(keys: string[]) {
    for (const k of keys) {
      // Remove the per-upload uuid folder entirely.
      await rm(path.dirname(this.resolve(k)), { recursive: true, force: true });
    }
  }
}

class BlobStore implements FileStore {
  readonly mode = "blob" as const;
  async put(key: string, bytes: Buffer, mime: string) {
    await put(key, bytes, { access: "private", contentType: mime, addRandomSuffix: false, allowOverwrite: false });
  }
  async get(key: string) {
    const r = await get(key, { access: "private", useCache: false });
    if (!r || !r.stream) throw new Error("File not found in storage");
    return Buffer.from(await new Response(r.stream).arrayBuffer());
  }
  async stat(key: string) {
    try {
      const h = await head(key);
      return { size: h.size, mime: h.contentType };
    } catch {
      return null;
    }
  }
  async delete(keys: string[]) {
    if (keys.length) await del(keys);
  }
}

let store: FileStore | null = null;
export function fileStore(): FileStore {
  if (!store) {
    // Connecting a Blob store sets BLOB_STORE_ID (the SDK then signs in with Vercel OIDC);
    // older stores set BLOB_READ_WRITE_TOKEN instead.
    const hasBlob = !!(config.BLOB_STORE_ID || config.BLOB_READ_WRITE_TOKEN);
    if (onVercel && !hasBlob) {
      throw new Error("No Blob store on Vercel: connect a private Blob store to the API project.");
    }
    store = hasBlob ? new BlobStore() : new LocalStore();
  }
  return store;
}

/** Best-effort deletion that never throws (logged without file names). */
export async function deleteFilesQuietly(keys: string[]) {
  try {
    await fileStore().delete(keys);
  } catch (err) {
    console.error("[storage] failed to delete", keys.length, "file(s):", (err as Error).message);
  }
}

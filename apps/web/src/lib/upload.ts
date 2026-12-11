import { uploadPresigned } from "@vercel/blob/client";
import { api, ApiError, type AppConfig } from "./api";

export interface UploadResult {
  documentId: string;
  versionId: string;
  versionN: number;
}

const safeName = (n: string) => n.replace(/[^\w.\- ()]+/g, "_").slice(0, 120) || "file";

/**
 * Local/Docker: multipart to the API. Vercel: straight from the browser to private
 * Blob storage (bypasses the serverless body limit), then register it with the API.
 */
export async function uploadFile(
  cfg: AppConfig,
  file: File,
  /** A new version of this document, or else a new document in `projectId`. */
  target: { documentId?: string; projectId: string },
  onProgress: (pct: number) => void,
): Promise<UploadResult> {
  if (file.size > cfg.maxUploadMb * 1024 * 1024) {
    throw new ApiError(413, `“${file.name}” is larger than ${cfg.maxUploadMb} MB.`);
  }
  if (cfg.uploadMode === "blob") {
    const { prefix } = await api<{ prefix: string }>("/uploads/prefix");
    const pathname = `${prefix}${crypto.randomUUID()}/${safeName(file.name)}`;
    // One presigned PUT (files are at most MAX_UPLOAD_MB, well under Blob's single-upload limit).
    const blob = await uploadPresigned(pathname, file, {
      access: "private",
      handleUploadUrl: "/api/uploads/blob",
      headers: { "x-docchat": "1" },
      contentType: file.type || guessType(file.name),
      onUploadProgress: (e) => onProgress(e.percentage),
    });
    return api<UploadResult>("/documents", { method: "POST", json: { fileKey: blob.pathname, filename: file.name, ...target } });
  }

  return new Promise<UploadResult>((resolve, reject) => {
    const form = new FormData();
    if (target.documentId) form.append("documentId", target.documentId);
    else form.append("projectId", target.projectId);
    form.append("file", file, file.name);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/uploads/direct");
    xhr.setRequestHeader("x-docchat", "1");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress((e.loaded / e.total) * 100);
    xhr.onload = () => {
      let body: { error?: string } & Partial<UploadResult> = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as UploadResult);
      else reject(new ApiError(xhr.status, body.error ?? `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new ApiError(0, "Network error while uploading."));
    xhr.send(form);
  });
}

function guessType(name: string) {
  const ext = name.toLowerCase().split(".").pop();
  return ext === "pdf"
    ? "application/pdf"
    : ext === "docx"
      ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      : ext === "md"
        ? "text/markdown"
        : "text/plain";
}

export function titleFromFilename(filename: string) {
  return filename.replace(/\.(pdf|docx|txt|md|markdown)$/i, "").replace(/[_]+/g, " ").trim().slice(0, 200) || "Untitled";
}

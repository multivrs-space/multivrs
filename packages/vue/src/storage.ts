// Uploads from Vue, straight from the browser to storage.
//
//   const { upload, progress, uploading } = useUpload({ endpoint: "/api/upload" });
//   <input type="file" @change="(e) => upload(e.target.files[0])" />
//
// `endpoint` is a route on your server that answers with handleUpload from
// your server's Multivrs package: it decides who may upload what.

import { uploadStore } from "@multivrs/js/stores";
import type { UploadedFile } from "@multivrs/storage/client";
import { type ComputedRef, computed, onScopeDispose } from "vue";
import { refTo } from "./plugin";

export type { UploadedFile } from "@multivrs/storage/client";

export interface UseUpload {
  upload(file: File, options?: { pathname?: string }): Promise<UploadedFile>;
  /** How much of the current file has been sent, from 0 to 1. */
  progress: ComputedRef<number>;
  uploading: ComputedRef<boolean>;
  error: ComputedRef<Error | null>;
  /** The last file that finished. */
  file: ComputedRef<UploadedFile | null>;
  /** Stop the upload in progress. */
  cancel(): void;
}

export function useUpload({ endpoint }: { endpoint: string }): UseUpload {
  const store = uploadStore({ endpoint });
  const now = refTo(store);
  onScopeDispose(store.cancel);
  return {
    cancel: store.cancel,
    error: computed(() => now.value.error),
    file: computed(() => now.value.file),
    progress: computed(() => now.value.progress),
    upload: store.upload,
    uploading: computed(() => now.value.uploading),
  };
}

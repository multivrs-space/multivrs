// Uploads from Angular, straight from the browser to storage.
//
//   avatar = injectUpload({ endpoint: "/api/upload" });
//   <input #picker type="file" (change)="avatar.upload(picker.files![0])" />
//   @if (avatar.uploading()) { <progress [value]="avatar.progress()"></progress> }
//
// `endpoint` is a route on your server that answers with handleUpload from
// your server's Multivrs package: it decides who may upload what.

import { computed, DestroyRef, inject, type Signal } from "@angular/core";
import { type UploadStore, uploadStore } from "@multivrs/js/stores";
import type { UploadedFile } from "@multivrs/storage/client";
import { signalOf } from "./provide";

export type { UploadedFile } from "@multivrs/storage/client";

export interface InjectUpload extends Pick<UploadStore, "upload" | "cancel"> {
  /** How much of the current file has been sent, from 0 to 1. */
  progress: Signal<number>;
  uploading: Signal<boolean>;
  error: Signal<Error | null>;
  /** The last file that finished. */
  file: Signal<UploadedFile | null>;
}

export function injectUpload({ endpoint }: { endpoint: string }): InjectUpload {
  const store = uploadStore({ endpoint });
  const now = signalOf(store);
  inject(DestroyRef).onDestroy(store.cancel);
  return {
    cancel: store.cancel,
    error: computed(() => now().error),
    file: computed(() => now().file),
    progress: computed(() => now().progress),
    upload: store.upload,
    uploading: computed(() => now().uploading),
  };
}

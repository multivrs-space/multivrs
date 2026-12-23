// Uploads from Svelte, straight from the browser to storage.
//
//   const avatar = useUpload({ endpoint: "/api/upload" });
//   <input type="file" onchange={(e) => avatar.upload(e.currentTarget.files[0])} />
//   {#if avatar.uploading}<progress value={avatar.progress}></progress>{/if}
//
// `endpoint` is a route on your server that answers with handleUpload from
// your server's Multivrs package: it decides who may upload what.

import { type Uploading, type UploadStore, uploadStore } from "@multivrs/js/stores";
import { onDestroy } from "svelte";
import { reading } from "./context";

export type { UploadedFile } from "@multivrs/storage/client";

export type UseUpload = Readonly<Uploading> & Pick<UploadStore, "upload" | "cancel">;

export function useUpload({ endpoint }: { endpoint: string }): UseUpload {
  const store = uploadStore({ endpoint });
  const now = reading(store);
  onDestroy(store.cancel);
  return {
    cancel: store.cancel,
    get error() {
      return now().error;
    },
    get file() {
      return now().file;
    },
    get progress() {
      return now().progress;
    },
    upload: store.upload,
    get uploading() {
      return now().uploading;
    },
  };
}

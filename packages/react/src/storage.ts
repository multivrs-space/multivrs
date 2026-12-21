"use client";

// Uploads from React, straight from the browser to storage.
//
//   const { upload, progress, uploading } = useUpload({ endpoint: "/api/upload" });
//   <input type="file" onChange={(e) => upload(e.target.files![0])} />
//
// `endpoint` is a route on your server that answers with handleUpload from
// @multivrs/storage: it decides who may upload what.

import { upload as send, type UploadedFile } from "@multivrs/storage/client";
import { useCallback, useEffect, useRef, useState } from "react";

export type { UploadedFile } from "@multivrs/storage/client";

export interface UseUpload {
  upload(file: File, options?: { pathname?: string }): Promise<UploadedFile>;
  /** How much of the current file has been sent, from 0 to 1. */
  progress: number;
  uploading: boolean;
  error: Error | null;
  /** The last file that finished. */
  file: UploadedFile | null;
  /** Stop the upload in progress. */
  cancel(): void;
}

export function useUpload({ endpoint }: { endpoint: string }): UseUpload {
  const [progress, setProgress] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [file, setFile] = useState<UploadedFile | null>(null);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  const upload = useCallback(
    async (chosen: File, options: { pathname?: string } = {}) => {
      current.current?.abort();
      const controller = new AbortController();
      current.current = controller;
      setProgress(0);
      setUploading(true);
      setError(null);
      try {
        const done = await send(chosen, {
          endpoint,
          pathname: options.pathname,
          onProgress: setProgress,
          signal: controller.signal,
        });
        setFile(done);
        return done;
      } catch (thrown) {
        const failure = thrown instanceof Error ? thrown : new Error(String(thrown));
        setError(failure);
        throw failure;
      } finally {
        if (current.current === controller) {
          current.current = null;
          setUploading(false);
        }
      }
    },
    [endpoint],
  );

  const cancel = useCallback(() => current.current?.abort(), []);
  return { upload, progress, uploading, error, file, cancel };
}

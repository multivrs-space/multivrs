"use client";

import { useState } from "react";
import { toast } from "sonner";
import { apiRequest } from "@/features/dashboard/lib/api-resource";
import type { PreparedUpload } from "@/features/dashboard/types/storage.types";
import { readableError } from "@/lib/api/request.client";

/** Send files to a project, one after another. */
export function useUploads(projectId: string, onDone: () => void) {
  const [sending, setSending] = useState<string | null>(null);
  const path = `/api/projects/${projectId}/files`;

  async function uploadOne(file: File, visibility: "public" | "private") {
    const prepared = await apiRequest<PreparedUpload>(
      path,
      "The upload didn't start",
      {
        body: {
          contentType: file.type || undefined,
          pathname: file.name,
          size: file.size,
          visibility,
        },
        method: "POST",
      },
    );
    const sent = await fetch(prepared.uploadUrl, {
      body: file,
      headers: prepared.headers,
      method: "PUT",
    });
    if (!sent.ok) throw new Error("The file couldn't be sent");
    await apiRequest(`${path}/complete`, "The upload didn't finish", {
      body: { pathname: file.name },
      method: "POST",
    });
  }

  async function upload(files: File[], visibility: "public" | "private") {
    if (sending) return;
    let done = 0;
    for (const file of files) {
      setSending(file.name);
      try {
        await uploadOne(file, visibility);
        done += 1;
      } catch (error) {
        toast.error(file.name, {
          description: readableError(error, "It wasn't uploaded"),
        });
      }
    }
    setSending(null);
    if (done) {
      toast.success(done === 1 ? "File uploaded" : `${done} files uploaded`);
      onDone();
    }
  }

  return { sending, upload };
}

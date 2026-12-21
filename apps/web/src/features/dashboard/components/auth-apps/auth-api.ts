"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import {
  apiRequest,
  useApiResource,
} from "@/features/dashboard/lib/api-resource";
import type { AuthAppSettings } from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import type { AuthAppSettingsPatch } from "@/lib/schemas/auth-app.schemas";

/** Call the dashboard's API; failures carry the API's own message. */
export function authRequest<T>(
  path: string,
  fallback: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
): Promise<T> {
  return apiRequest<T>(`/api/auth-apps${path}`, fallback, init);
}

/** Load from the API and again when `path` changes. */
export function useAuthResource<T>(path: string, fallback: string) {
  return useApiResource<T>(`/api/auth-apps${path}`, fallback);
}

/** Save part of an app's settings. Resolves to what was stored, or null. */
export function useAuthSettings(appId: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function save(
    patch: AuthAppSettingsPatch,
    done: string,
  ): Promise<AuthAppSettings | null> {
    setBusy(true);
    try {
      const settings = await authRequest<AuthAppSettings>(
        `/${appId}/settings`,
        "The change wasn't saved",
        { body: patch, method: "PATCH" },
      );
      toast.success(done);
      router.refresh();
      return settings;
    } catch (error) {
      toast.error(readableError(error, "The change wasn't saved"));
      return null;
    } finally {
      setBusy(false);
    }
  }

  return { busy, save };
}

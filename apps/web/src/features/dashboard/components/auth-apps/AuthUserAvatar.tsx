"use client";

import { useState } from "react";
import type { AuthUser } from "@/features/dashboard/types/auth-app.types";

export function AuthUserAvatar({
  user,
}: {
  user: Pick<AuthUser, "name" | "email" | "image_url">;
}) {
  const [broken, setBroken] = useState(false);
  const image = user.image_url?.startsWith("https://") ? user.image_url : null;
  if (image && !broken) {
    return (
      // biome-ignore lint/performance/noImgElement: the provider's own address.
      <img
        alt=""
        className="size-8 shrink-0 rounded-full object-cover"
        onError={() => setBroken(true)}
        referrerPolicy="no-referrer"
        src={image}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="surface-inset grid size-8 shrink-0 place-items-center rounded-full text-[12px] font-medium text-muted-foreground"
    >
      {[...(user.name || user.email || "?")][0]?.toUpperCase()}
    </span>
  );
}

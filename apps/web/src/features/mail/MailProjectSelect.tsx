"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { Label } from "@/components/ui/label";
import { ConnectChoice } from "@/features/dashboard/components/ConnectChoice";
import { useApiResource } from "@/features/dashboard/lib/api-resource";
import { MAIL_SELECT } from "@/features/mail/MailFormControls";
import type { DomainProjectOption } from "@/lib/services/domain.service";

/**
 * The project a mail form is for, and whether to link it to the rest of the
 * project (`connects` says what that does). Asked only when it's new there.
 */
export function MailProjectSelect({
  connects,
  fixed,
  value,
}: {
  connects?: string;
  /** Already inside a project: only the question is left. */
  fixed?: boolean;
  value: string | null;
}) {
  const { username = "" } = useParams<{ username?: string }>();
  const { data } = useApiResource<DomainProjectOption[]>(
    `/api/projects/options?account=${encodeURIComponent(username)}`,
    "The projects didn't load",
  );
  const [chosen, setChosen] = useState(value ?? "");
  if (fixed) return connects ? <ConnectChoice description={connects} /> : null;
  // One they can't open stays as it is.
  if (!data?.length || (value && !data.some(({ id }) => id === value))) {
    return null;
  }
  return (
    <>
      <div className="space-y-1.5">
        <Label
          className="text-[12px] text-muted-foreground"
          htmlFor="mail-project"
        >
          Project
        </Label>
        <select
          className={MAIL_SELECT}
          id="mail-project"
          name="projectId"
          onChange={(event) => setChosen(event.target.value)}
          value={chosen}
        >
          <option value="">No project</option>
          {data.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </div>
      {connects && chosen && chosen !== value ? (
        <ConnectChoice
          description={connects}
          key={chosen}
          project={data.find(({ id }) => id === chosen)?.name}
        />
      ) : null}
    </>
  );
}

/** What connecting a mailbox to a project does. */
export const MAILBOX_CONNECTS =
  "If it's a sending or no-reply mailbox, the project's Auth emails come from it and its code gets a key to send with.";

"use client";

import { DASH_FIELD } from "@/components/dashboard/menu";
import { LiveSquareTerminal } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type { BuildSettingKey } from "@/lib/deployments/build-settings";
import { cn } from "@/lib/utils";

const LABEL = "block space-y-1.5 text-[12px] font-medium text-muted-foreground";

const FIELDS: { key: BuildSettingKey; label: string; placeholder: string }[] = [
  {
    key: "rootDirectory",
    label: "Root directory",
    placeholder: "Repository root",
  },
  {
    key: "installCommand",
    label: "Install command",
    placeholder: "Picked from the lockfile",
  },
  {
    key: "buildCommand",
    label: "Build command",
    placeholder: "Picked from the framework",
  },
  {
    key: "outputDirectory",
    label: "Output directory",
    placeholder: "Found after the build",
  },
];

interface ProjectBuildCardProps {
  build: Record<BuildSettingKey, string>;
  busy: "delete" | "save" | null;
  changed: boolean;
  onChange: (patch: Partial<Record<BuildSettingKey, string>>) => void;
  onSave: () => void;
}

/** The folder a repository build runs in and the commands it uses. */
export function ProjectBuildCard({
  build,
  busy,
  changed,
  onChange,
  onSave,
}: ProjectBuildCardProps) {
  return (
    <SettingsCard id="build">
      <SettingsCardBody
        description="Every build from the repository uses these, redeploys included."
        icon={LiveSquareTerminal}
        title="Build"
      >
        <div className="grid max-w-xl gap-4">
          {FIELDS.map((field) => (
            <label
              className={LABEL}
              htmlFor={`project-${field.key}`}
              key={field.key}
            >
              <span>{field.label}</span>
              <input
                className={cn(
                  DASH_FIELD,
                  "w-full border px-3 font-geist-mono text-[12.5px]",
                )}
                id={`project-${field.key}`}
                maxLength={field.key.endsWith("Command") ? 2_000 : 500}
                onChange={(event) =>
                  onChange({ [field.key]: event.target.value })
                }
                placeholder={field.placeholder}
                spellCheck={false}
                value={build[field.key]}
              />
            </label>
          ))}
        </div>
      </SettingsCardBody>
      <SettingsCardFooter
        action={
          <Button
            disabled={busy !== null || !changed}
            onClick={onSave}
            size="sm"
            variant="hero"
          >
            {busy === "save" ? "Saving…" : "Save changes"}
          </Button>
        }
        helperText="Leave a field empty to detect it. In a monorepo, set the app's folder, like apps/web."
      />
    </SettingsCard>
  );
}

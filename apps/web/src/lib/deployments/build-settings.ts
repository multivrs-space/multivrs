import type { CreateDeploymentInput } from "@multivrs/client";

export const BUILD_SETTING_KEYS = [
  "rootDirectory",
  "installCommand",
  "buildCommand",
  "outputDirectory",
] as const;
export type BuildSettingKey = (typeof BUILD_SETTING_KEYS)[number];
/** A project's stored build settings. Null: the repository root, or detected. */
export type BuildSettings = Record<BuildSettingKey, string | null>;

const FOLDERS: ReadonlySet<BuildSettingKey> = new Set([
  "rootDirectory",
  "outputDirectory",
]);

function stored(key: BuildSettingKey, value: string | null): string | null {
  let text = value?.trim() ?? "";
  if (FOLDERS.has(key)) {
    text = text.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
    if (text === ".") text = "";
  }
  return text || null;
}

/**
 * The settings to store from a create or update. A key left out stays as it
 * is; a blank one (or "." for a folder) goes back to detected.
 */
export function storedBuildSettings(
  input: Partial<Record<BuildSettingKey, string | null | undefined>>,
): Partial<BuildSettings> {
  const settings: Partial<BuildSettings> = {};
  for (const key of BUILD_SETTING_KEYS) {
    const value = input[key];
    if (value !== undefined) settings[key] = stored(key, value);
  }
  return settings;
}

/**
 * A repository build's input, with the project's stored settings wherever the
 * deploy names none, so redeploys build the same folder the same way.
 */
export function withProjectBuildSettings(
  input: CreateDeploymentInput,
  project: BuildSettings,
): CreateDeploymentInput {
  const filled = { ...input };
  for (const key of BUILD_SETTING_KEYS) {
    const value = project[key];
    if (!filled[key]?.trim() && value) filled[key] = value;
  }
  return filled;
}

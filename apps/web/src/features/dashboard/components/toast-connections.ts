import { toast } from "sonner";
import type { ProjectConnections } from "@/features/dashboard/types/project-connections.types";

/** Say what was connected by itself, and what still needs a person. */
export function toastConnections(
  done: string,
  connections: ProjectConnections | null,
) {
  toast.success(done, {
    description: connections?.connected.length
      ? `Connected: ${connections.connected.join(". ")}.`
      : connections && !connections.skipped.length
        ? "There was nothing new to connect."
        : undefined,
  });
  if (connections?.skipped.length) {
    toast.warning("Some things were left as they were", {
      description: `${connections.skipped.join(". ")}.`,
      duration: 12_000,
    });
  }
}

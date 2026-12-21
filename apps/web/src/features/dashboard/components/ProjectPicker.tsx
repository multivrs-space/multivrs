"use client";

import {
  DASH_FIELD,
  DASH_MENU,
  DASH_MENU_ITEM,
} from "@/components/dashboard/menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { DomainProjectOption } from "@/lib/services/domain.service";

/** Which project a page is about, where it can be any of the account's. */
export function ProjectPicker({
  onChange,
  projects,
  value,
}: {
  onChange: (projectId: string) => void;
  projects: DomainProjectOption[];
  value: string;
}) {
  return (
    <Select onValueChange={(next) => next && onChange(next)} value={value}>
      <SelectTrigger
        aria-label="Project"
        className={`${DASH_FIELD} min-w-44 max-w-64`}
      >
        <SelectValue>
          {projects.find((project) => project.id === value)?.name}
        </SelectValue>
      </SelectTrigger>
      <SelectContent className={DASH_MENU}>
        {projects.map((project) => (
          <SelectItem
            className={DASH_MENU_ITEM}
            key={project.id}
            value={project.id}
          >
            {project.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

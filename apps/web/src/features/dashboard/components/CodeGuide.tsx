"use client";

import { type ReactNode, useState } from "react";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { LiveSquareTerminal } from "@/components/icons/animated";
import { CodeBlock } from "./CodeBlock";

export interface GuideStep {
  label: string;
  file: string;
  code: string;
}

/** The few files that connect an app to something, one at a time. */
export function CodeGuide({
  children,
  description,
  steps,
  title,
}: {
  /** A note under the code. */
  children?: ReactNode;
  description: string;
  steps: GuideStep[];
  title: string;
}) {
  const [chosen, setChosen] = useState(steps[0]?.label ?? "");
  const step = steps.find(({ label }) => label === chosen) ?? steps[0];
  if (!step) return null;
  return (
    <DashCard>
      <DashCardHeader
        action={
          <SegmentedControl
            aria-label="Step"
            className="max-w-full overflow-x-auto"
            onChange={setChosen}
            options={steps.map(({ label }) => ({ label, value: label }))}
            value={step.label}
          />
        }
        className="flex-wrap"
        description={description}
        icon={LiveSquareTerminal}
        title={title}
      />
      <CodeBlock className="m-5 mt-4" code={step.code} file={step.file} />
      {children ? (
        <p className="px-5 pb-5 text-[12.5px] leading-relaxed text-muted-foreground">
          {children}
        </p>
      ) : null}
    </DashCard>
  );
}

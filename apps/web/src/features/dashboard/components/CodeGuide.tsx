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

/** The same thing in one framework or language. */
export interface FrameworkGuide {
  name: string;
  /** What to run first, if anything. */
  install?: string;
  steps: GuideStep[];
}

/** The few files that connect an app to something, one at a time. */
export function CodeGuide({
  children,
  description,
  guides,
  title,
}: {
  /** A note under the code. */
  children?: ReactNode;
  description: string;
  /** One for each framework, the first shown first. */
  guides: FrameworkGuide[];
  title: string;
}) {
  const [framework, setFramework] = useState(guides[0]?.name ?? "");
  const [chosen, setChosen] = useState("");
  const guide = guides.find(({ name }) => name === framework) ?? guides[0];
  const step =
    guide?.steps.find(({ label }) => label === chosen) ?? guide?.steps[0];
  if (!guide || !step) return null;
  return (
    <DashCard>
      <DashCardHeader
        action={
          guide.steps.length > 1 ? (
            <SegmentedControl
              aria-label="Step"
              className="max-w-full overflow-x-auto whitespace-nowrap"
              onChange={setChosen}
              options={guide.steps.map(({ label }) => ({
                label,
                value: label,
              }))}
              value={step.label}
            />
          ) : null
        }
        className="flex-wrap"
        description={description}
        icon={LiveSquareTerminal}
        title={title}
      />
      <div className="px-5 pt-4">
        <SegmentedControl
          aria-label="Framework"
          className="max-w-full overflow-x-auto whitespace-nowrap"
          onChange={setFramework}
          options={guides.map(({ name }) => ({ label: name, value: name }))}
          value={guide.name}
        />
      </div>
      <CodeBlock className="m-5 mt-4" code={step.code} file={step.file} />
      {guide.install || children ? (
        <p className="px-5 pb-5 text-[12.5px] leading-relaxed text-muted-foreground">
          {guide.install ? (
            <>
              Install it with{" "}
              <code className="font-geist-mono text-foreground">
                {guide.install}
              </code>
              .{" "}
            </>
          ) : null}
          {children}
        </p>
      ) : null}
    </DashCard>
  );
}

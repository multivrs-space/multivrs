"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { DASH_DIALOG } from "@/components/dashboard/menu";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { AssignDomainNameStep } from "@/features/dashboard/components/AssignDomainNameStep";
import { AssignDomainTargetStep } from "@/features/dashboard/components/AssignDomainTargetStep";
import type { DomainProjectOption } from "@/lib/services/domain.service";

interface AssignDomainProjectDialogProps {
  domainId: string;
  hostname: string;
  projects?: DomainProjectOption[];
}

export function AssignDomainProjectDialog({
  domainId,
  hostname,
  projects = [],
}: AssignDomainProjectDialogProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<1 | 2>(1);
  const [subdomain, setSubdomain] = useState("");
  const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
  const [projectSearch, setProjectSearch] = useState("");
  const [projectDropdownOpen, setProjectDropdownOpen] = useState(false);
  const [connect, setConnect] = useState<boolean | null>(null);
  const [pending, startTransition] = useTransition();
  const fullDomain = subdomain ? `${subdomain}.${hostname}` : hostname;
  const selectedProject = projects.find((project) => project.id === projectId);

  function reset() {
    setStep(1);
    setSubdomain("");
    setProjectSearch("");
    setProjectDropdownOpen(false);
    setOpen(false);
  }

  function submit() {
    if (!projectId || connect === null) return;
    startTransition(async () => {
      const response = await fetch(`/api/domains/${domainId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ connect: Boolean(connect), projectId }),
      });
      if (!response.ok) {
        toast.error(`Unable to connect ${fullDomain}`);
        return;
      }
      toast.success(
        `${fullDomain} connected to ${selectedProject?.name ?? "project"}`,
      );
      reset();
      router.refresh();
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => (value ? setOpen(true) : reset())}
    >
      <Button onClick={() => setOpen(true)} size="sm" variant="hero">
        Connect
      </Button>
      <DialogContent className={`${DASH_DIALOG} max-w-md`}>
        {step === 1 ? (
          <AssignDomainNameStep
            fullDomain={fullDomain}
            hostname={hostname}
            subdomain={subdomain}
            onCancel={reset}
            onContinue={() => {
              setProjectId((current) => current || projects[0]?.id || "");
              setStep(2);
            }}
            onSubdomainChange={(value) =>
              setSubdomain(value.toLowerCase().trim())
            }
          />
        ) : (
          <AssignDomainTargetStep
            fullDomain={fullDomain}
            pending={pending}
            connect={connect}
            onConnectChange={setConnect}
            projectId={projectId}
            projectSearch={projectSearch}
            projects={projects}
            selectedProject={selectedProject}
            dropdownOpen={projectDropdownOpen}
            onBack={() => setStep(1)}
            onDropdownChange={setProjectDropdownOpen}
            onProjectChange={(id) => {
              setProjectId(id);
              setConnect(null);
              setProjectDropdownOpen(false);
            }}
            onSearchChange={setProjectSearch}
            onSubmit={submit}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

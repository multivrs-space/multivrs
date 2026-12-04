"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { LiveRefresh, LiveShieldCheck } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";

const verificationResponseSchema = z.object({
  status: z.string(),
  verified: z.boolean(),
  missingRecords: z.number().default(0),
  doubledRecords: z.number().default(0),
  stalled: z.boolean().default(false),
});

const errorResponseSchema = z.object({
  error: z.object({ message: z.string() }),
});

async function requestDomainVerification(domainId: string) {
  const response = await fetch(`/api/mail/domains/${domainId}/verify`, {
    method: "POST",
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const error = errorResponseSchema.safeParse(body);
    throw new Error(
      error.success ? error.data.error.message : "DNS verification failed",
    );
  }
  return verificationResponseSchema.parse(await response.json());
}

export function MailDomainVerifyButton({
  domainId,
  verified,
}: {
  domainId: string;
  verified: boolean;
}) {
  const router = useRouter();
  const [checking, setChecking] = useState(false);

  function verify() {
    setChecking(true);
    void requestDomainVerification(domainId)
      .then((result) => {
        if (result.verified) {
          toast.success("Sending domain verified");
        } else if (result.doubledRecords > 0) {
          toast.error(
            result.doubledRecords === 1
              ? "1 record was saved with the domain twice. Set its Host to the value shown in the table."
              : `${result.doubledRecords} records were saved with the domain twice. Set their Host to the values shown in the table.`,
          );
        } else if (result.missingRecords > 0) {
          toast.error(
            result.missingRecords === 1
              ? "1 required DNS record isn't live yet. Check the row marked Not found."
              : `${result.missingRecords} required DNS records aren't live yet. Check the rows marked Not found.`,
          );
        } else if (result.stalled) {
          toast.error(
            "Your records are correct, but verification for this domain expired. Remove it and add it again, then replace the 3 DKIM records with the new ones.",
          );
        } else {
          toast.info(
            "All records found. Multivrs is confirming them, which usually takes a few minutes.",
          );
        }
        router.refresh();
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : "Unable to reach the mail verification service",
        );
      })
      .then(() => setChecking(false));
  }

  return (
    <Button
      data-icon-trigger
      disabled={checking}
      onClick={verify}
      size="sm"
      variant="raised"
    >
      {verified ? (
        <LiveShieldCheck strokeWidth={1.75} />
      ) : (
        <LiveRefresh
          className={checking ? "animate-spin" : undefined}
          strokeWidth={1.75}
        />
      )}
      {checking ? "Refreshing…" : "Refresh now"}
    </Button>
  );
}

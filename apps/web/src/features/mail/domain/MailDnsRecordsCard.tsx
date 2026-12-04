import { CopyButton } from "@/components/CopyButton";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { StatusOrb } from "@/components/dashboard/StatusOrb";
import { LiveNotebookTabs } from "@/components/icons/animated";
import { LocalTime } from "@/components/LocalTime";
import {
  type DnsRecordRow,
  recordStatus,
} from "@/features/mail/domain/mail-domain-checks";
import { doubledDnsName, hostFieldValue } from "@/lib/mail/dns-host";

const GRID =
  "grid-cols-[64px_minmax(200px,1fr)_minmax(280px,1.5fr)_64px_64px_150px]";

function Value({ value, full }: { value: string; full?: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="min-w-0">
        <span
          className="block truncate font-geist-mono text-[12px] text-foreground/80"
          title={full ?? value}
        >
          {value}
        </span>
        {full && full !== value ? (
          <span
            className="block truncate font-geist-mono text-[10.5px] text-muted-foreground"
            title={full}
          >
            {full}
          </span>
        ) : null}
      </span>
      <CopyButton className="size-7 shrink-0" text={value} />
    </span>
  );
}

interface MailDnsRecordsCardProps {
  records: DnsRecordRow[];
  receivingPurpose: string;
  automatic: boolean;
  checkedAt: string | null;
  /** The zone the Host values are relative to; unknown when DNS didn't say. */
  zone: string | null;
}

/** Every record to publish, each with a copy key and its live status. */
export function MailDnsRecordsCard({
  records,
  receivingPurpose,
  automatic,
  checkedAt,
  zone,
}: MailDnsRecordsCardProps) {
  const doubled = zone
    ? records.find((record) => record.status === "doubled")
    : undefined;
  return (
    <DashCard aria-label="DNS records">
      <DashCardHeader
        action={
          checkedAt ? (
            <span className="font-geist-mono text-[10.5px] text-muted-foreground">
              Checked <LocalTime value={checkedAt} />
            </span>
          ) : null
        }
        description="Add the MX on the domain itself only if its mail should arrive here."
        icon={LiveNotebookTabs}
        title="DNS records"
      />
      {doubled && zone ? (
        <p
          className="mx-5 mt-4 rounded-tile border border-destructive/25 bg-destructive/[0.06] px-4 py-3 text-[13px] leading-relaxed text-foreground/85"
          role="alert"
        >
          Some records were saved with the domain twice, as{" "}
          <span className="font-geist-mono text-[12px]">
            {doubledDnsName(zone, doubled.name)}
          </span>
          . Edit each one marked Domain added twice and set its Host to the
          value shown below, without{" "}
          <span className="font-geist-mono text-[12px]">.{zone}</span>.
        </p>
      ) : null}
      <div className="mt-4 overflow-x-auto">
        <div className="min-w-[960px] px-2 pb-2">
          <div
            className={`grid ${GRID} gap-4 px-3 py-2 font-geist-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground`}
          >
            <span>Type</span>
            <span>{zone ? "Host" : "Name"}</span>
            <span>Value</span>
            <span>TTL</span>
            <span>Priority</span>
            <span>Status</span>
          </div>
          <div className="divide-y divide-hairline">
            {records.map((record) => {
              const status = recordStatus(record, receivingPurpose, automatic);
              return (
                <div
                  className={`grid ${GRID} items-center gap-4 rounded-tile px-3 py-3 transition-colors hover:bg-foreground/[0.025]`}
                  key={record.id}
                >
                  <span className="surface-inset w-fit rounded-md px-2 py-0.5 font-geist-mono text-[11px] font-semibold text-foreground/80">
                    {record.type}
                  </span>
                  {zone ? (
                    <Value
                      full={record.name}
                      value={hostFieldValue(zone, record.name)}
                    />
                  ) : (
                    <Value value={record.name} />
                  )}
                  <Value value={record.value} />
                  <span className="font-geist-mono text-[12px] text-muted-foreground">
                    {record.ttl}
                  </span>
                  <span className="font-geist-mono text-[12px] text-muted-foreground">
                    {record.priority ?? "—"}
                  </span>
                  <StatusOrb
                    className="w-fit"
                    label={status.label}
                    pill
                    tone={status.tone}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </DashCard>
  );
}

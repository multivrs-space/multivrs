import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { LiveNetwork, LivePlus } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { DnsRecordsTable } from "@/features/dashboard/components/DnsRecordsTable";
import type { DnsRecord, DomainDnsOverview } from "@/lib/domains/dns.types";

interface DomainDnsRecordsSectionProps {
  overview: DomainDnsOverview;
  hostname: string;
  /** Who hosts the domain's DNS today, when its nameservers are recognised. */
  dnsHostName: string | null;
  enabling: boolean;
  onAdd(): void;
  onEdit(record: DnsRecord): void;
  onEnable(): void;
  onRemove(record: DnsRecord): void;
}

/**
 * The domain's Multivrs DNS zone. Its records only answer for the domain once
 * the nameservers point here, so the card says so whenever they don't.
 */
export function DomainDnsRecordsSection(props: DomainDnsRecordsSectionProps) {
  const { overview } = props;
  const count = overview.records.length;
  const host = props.dnsHostName ?? "your current DNS host";
  return (
    <DashCard aria-label="DNS records">
      <DashCardHeader
        action={
          overview.managed ? (
            <Button
              data-icon-trigger
              onClick={props.onAdd}
              size="sm"
              variant="hero"
            >
              <LivePlus strokeWidth={2} />
              Add record
            </Button>
          ) : (
            <Button
              data-icon-trigger
              disabled={props.enabling}
              onClick={props.onEnable}
              size="sm"
              variant="raised"
            >
              {props.enabling ? "Enabling…" : "Enable Multivrs DNS"}
            </Button>
          )
        }
        description={
          overview.managed
            ? `${count} authoritative ${count === 1 ? "record" : "records"}`
            : "Off for this domain"
        }
        icon={LiveNetwork}
        title="DNS records"
      />
      {overview.managed ? (
        <>
          {overview.delegated ? null : (
            <p className="surface-inset mx-2 mt-4 rounded-tile px-3 py-2.5 text-[12.5px] leading-relaxed text-muted-foreground">
              These records aren't live yet. {props.hostname} still uses {host}
              's nameservers, so records here take effect only once you switch
              to the Multivrs nameservers below.
            </p>
          )}
          <DnsRecordsTable
            onEdit={props.onEdit}
            onRemove={props.onRemove}
            records={overview.records}
          />
        </>
      ) : (
        <div className="px-5 py-10 text-center">
          <p className="text-[13.5px] font-medium">
            {props.dnsHostName
              ? `DNS for ${props.hostname} is at ${props.dnsHostName}`
              : `DNS for ${props.hostname} is hosted elsewhere`}
          </p>
          <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
            Add the records above at {host} to point the domain here. Turn on
            Multivrs DNS only if you want to move all of its DNS to Multivrs.
          </p>
        </div>
      )}
    </DashCard>
  );
}

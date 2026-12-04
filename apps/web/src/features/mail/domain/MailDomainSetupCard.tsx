import { DashCard } from "@/components/dashboard/DashCard";
import { LiveCloud, LiveGlobe } from "@/components/icons/animated";

function Mono({ children }: { children: React.ReactNode }) {
  return (
    <span className="font-geist-mono text-[12px] text-foreground/80">
      {children}
    </span>
  );
}

interface MailDomainSetupCardProps {
  automatic: boolean;
  /** The customer's DNS host, read from the domain's nameservers. */
  host: {
    name: string;
    dnsUrl: string | null;
    note: string | null;
    acceptsFullName: boolean;
  } | null;
  /** The zone Host values are relative to. */
  zone: string | null;
}

/** How the records get published: by Multivrs, or by you at your provider. */
export function MailDomainSetupCard({
  automatic,
  host,
  zone,
}: MailDomainSetupCardProps) {
  const Icon = automatic ? LiveCloud : LiveGlobe;
  return (
    <DashCard aria-label="DNS setup">
      <div className="flex items-start gap-4 p-5" data-icon-trigger>
        <span className="surface-inset grid size-10 shrink-0 place-items-center rounded-tile text-primary">
          <Icon className="size-5" strokeWidth={1.75} />
        </span>
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-foreground">
            {automatic
              ? "Set up automatically"
              : host
                ? `Add these at ${host.name}`
                : "Add these at your DNS provider"}
          </h2>
          <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-muted-foreground">
            {automatic
              ? "Multivrs runs this domain's DNS, so the sending records are added and checked for you. Nothing to change at a registrar."
              : host
                ? `This domain's DNS is at ${host.name}. Add the records below there and Multivrs notices when they go live.`
                : "Keep the domain wherever it lives, like Namecheap, GoDaddy or Porkbun, and add the records below there. Multivrs notices when they go live."}
          </p>
          {!automatic && zone ? (
            <ul className="mt-3 max-w-3xl list-disc space-y-1 pl-4 text-[13px] leading-relaxed text-muted-foreground marker:text-muted-foreground/50">
              <li>
                Paste the Host shown below, like <Mono>bounces</Mono>, and{" "}
                <Mono>@</Mono> for {zone} itself.{" "}
                {host?.acceptsFullName ? null : (
                  <>
                    {host ? `${host.name} adds` : "Most providers add"}{" "}
                    <Mono>.{zone}</Mono> on their own, so pasting the full name
                    saves it twice.
                  </>
                )}
              </li>
              {host?.note ? <li>{host.note}</li> : null}
            </ul>
          ) : null}
          {!automatic && host?.dnsUrl ? (
            <a
              className="mt-3 inline-flex text-[13px] font-medium text-primary underline-offset-4 hover:underline"
              href={host.dnsUrl}
              rel="noreferrer"
              target="_blank"
            >
              Open {host.name} DNS settings
            </a>
          ) : null}
        </div>
      </div>
    </DashCard>
  );
}

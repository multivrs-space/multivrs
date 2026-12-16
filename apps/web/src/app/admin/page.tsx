import {
  CreditCard,
  Database,
  Globe,
  type LucideIcon,
  Mail,
  Rocket,
  ShieldCheck,
  Users,
} from "lucide-react";

import { getAdminOverview } from "@/app/admin/_actions/queries";
import {
  type DailyCount,
  getAdminStatistics,
} from "@/app/admin/_actions/statistics";
import { TrafficChart } from "@/components/dashboard/charts/TrafficChart";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import {
  formatWhole,
  percentChange,
  shareOf,
} from "@/components/dashboard/lib/format";
import { formatBytes } from "@/components/dashboard/lib/units";
import { Metric } from "@/components/dashboard/Metric";
import { type Stat, StatStrip } from "@/components/dashboard/StatStrip";

export const instant = false;

function shortDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function money(cents: number, currency: string): string {
  return new Intl.NumberFormat("en", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(cents / 100);
}

function providerLabel(provider: string): string {
  const labels: Record<string, string> = {
    credential: "Email & password",
    github: "GitHub",
    google: "Google",
  };
  return labels[provider] ?? provider;
}

function addOnLabel(key: string): string {
  const labels: Record<string, string> = {
    database: "Database",
    developer_seat: "Developer seats",
    mail_volume: "Mail volume",
    observability_plus: "Observability Plus",
    speed_insights: "Speed Insights",
    web_analytics_plus: "Web Analytics Plus",
  };
  return labels[key] ?? key.replaceAll("_", " ");
}

function share(part: number, whole: number): string {
  return `${shareOf(part, whole).toFixed(0)}% of all users`;
}

function Section({
  title,
  description,
  icon: Icon,
  stats,
  children,
}: {
  title: string;
  description: string;
  icon: LucideIcon;
  stats: Stat[];
  children?: React.ReactNode;
}) {
  return (
    <DashCard>
      <DashCardHeader
        description={description}
        mark={<Icon className="size-4" strokeWidth={1.75} />}
        title={title}
      />
      <div className="p-5 pt-4">
        <StatStrip stats={stats} />
        {children}
      </div>
    </DashCard>
  );
}

function Trend({
  title,
  description,
  series,
  valueLabel,
}: {
  title: string;
  description: string;
  series: DailyCount[];
  valueLabel: string;
}) {
  return (
    <DashCard>
      <DashCardHeader description={description} title={title} />
      <div className="min-h-0 flex-1 p-5">
        <TrafficChart
          buckets={series.map((point) => ({
            label: shortDay(point.day),
            value: point.count,
          }))}
          valueLabel={valueLabel}
        />
      </div>
    </DashCard>
  );
}

export default async function AdminOverviewPage() {
  const [stats, identity] = await Promise.all([
    getAdminStatistics(),
    getAdminOverview(),
  ]);
  const { people, plans, deploys, domains, mail, databases } = stats;
  const credentialTotal = identity.providerCounts.reduce(
    (sum, entry) => sum + entry.count,
    0,
  );
  const sales = domains.salesByCurrency.filter((sale) => sale.cents > 0);

  const headline: Stat[] = [
    {
      label: "Active, last 30 days",
      value: formatWhole(people.activeLast30Days),
      hint: share(people.activeLast30Days, people.signups),
    },
    {
      label: "Pro",
      value: formatWhole(plans.pro),
      hint: "Paying subscriptions",
    },
    {
      label: "Enterprise",
      value: formatWhole(plans.enterprise),
      hint: "Paying subscriptions",
    },
    {
      label: "Deployments",
      value: formatWhole(deploys.deployments),
      hint: `${formatWhole(deploys.deploymentsLast30Days)} in the last 30 days`,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <DashCard className="p-5">
          <Metric
            delta={percentChange(
              people.signupsLast30Days,
              people.signupsPrevious30Days,
            )}
            label="Sign-ups, all time"
            value={formatWhole(people.signups)}
          />
          <p className="mt-3 text-[13px] text-muted-foreground">
            {formatWhole(people.signupsLast7Days)} in the last 7 days ·{" "}
            {formatWhole(people.signupsLast30Days)} in the last 30
          </p>
        </DashCard>
        <DashCard className="p-5">
          <StatStrip stats={headline} />
        </DashCard>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Trend
          description="New accounts per day"
          series={people.signupTrend}
          title="Sign-ups, last 30 days"
          valueLabel="sign-ups"
        />
        <Trend
          description="Deployments started per day"
          series={deploys.trend}
          title="Deployments, last 30 days"
          valueLabel="deployments"
        />
      </div>

      <Section
        description="Active means signed in, used the API or CLI, deployed, ran SQL or sent mail"
        icon={Users}
        stats={[
          {
            label: "Active today",
            value: formatWhole(people.activeToday),
            hint: "Last 24 hours",
          },
          {
            label: "Active, 7 days",
            value: formatWhole(people.activeLast7Days),
            hint: share(people.activeLast7Days, people.signups),
          },
          {
            label: "Active, 30 days",
            value: formatWhole(people.activeLast30Days),
            hint: share(people.activeLast30Days, people.signups),
          },
          {
            label: "Teams",
            value: formatWhole(people.teams),
            hint: "Organizations created",
          },
        ]}
        title="People"
      />

      <Section
        description="Subscriptions that are active, on trial or past due"
        icon={CreditCard}
        stats={[
          { label: "Pro", value: formatWhole(plans.pro) },
          { label: "Enterprise", value: formatWhole(plans.enterprise) },
          {
            label: "Free",
            value: formatWhole(
              Math.max(0, people.signups - plans.pro - plans.enterprise),
            ),
            hint: "Accounts without a paid plan",
          },
          {
            label: "Payment problems",
            value: formatWhole(plans.paymentIssues),
            hint: "Past due or unpaid",
            tone: plans.paymentIssues > 0 ? "warn" : "default",
          },
          {
            label: "Canceling",
            value: formatWhole(plans.canceling),
            hint: "Ends at period end",
            tone: plans.canceling > 0 ? "warn" : "default",
          },
        ]}
        title="Plans"
      >
        <p className="mt-3 text-[12.5px] text-muted-foreground">
          Add-ons:{" "}
          {plans.addOns.length > 0
            ? plans.addOns
                .map(
                  (addOn) =>
                    `${addOnLabel(addOn.key)} ${formatWhole(addOn.count)}`,
                )
                .join(" · ")
            : "none active"}
        </p>
      </Section>

      <Section
        description="Projects and every deployment started"
        icon={Rocket}
        stats={[
          { label: "Projects", value: formatWhole(deploys.projects) },
          {
            label: "Deployments",
            value: formatWhole(deploys.deployments),
            hint: `${formatWhole(deploys.production)} to production`,
          },
          {
            label: "Last 30 days",
            value: formatWhole(deploys.deploymentsLast30Days),
          },
          {
            label: "Failed, 30 days",
            value: formatWhole(deploys.failedLast30Days),
            hint:
              deploys.successRateLast30Days === null
                ? "No finished builds"
                : `${(deploys.successRateLast30Days * 100).toFixed(0)}% succeeded`,
            tone: deploys.failedLast30Days > 0 ? "warn" : "default",
          },
        ]}
        title="Deploys"
      />

      <Section
        description="Domains bought through Multivrs and domains connected to projects"
        icon={Globe}
        stats={[
          {
            label: "Bought",
            value: formatWhole(domains.bought),
            hint: "Paid domain orders",
          },
          {
            label: "Domain sales",
            value:
              sales.length > 0
                ? sales
                    .map((sale) => money(sale.cents, sale.currency))
                    .join(" + ")
                : money(0, "usd"),
          },
          { label: "Connected", value: formatWhole(domains.connected) },
          {
            label: "Verified",
            value: formatWhole(domains.verified),
            hint: `${formatWhole(domains.connected - domains.verified)} waiting`,
          },
        ]}
        title="Domains"
      />

      <Section
        description="Messages sent and received through Multivrs Mail"
        icon={Mail}
        stats={[
          {
            label: "Emails sent",
            value: formatWhole(mail.sent),
            hint: `${formatWhole(mail.sentLast30Days)} in the last 30 days`,
          },
          {
            label: "Emails received",
            value: formatWhole(mail.received),
            hint: `${formatWhole(mail.receivedLast30Days)} in the last 30 days`,
          },
          { label: "Broadcasts sent", value: formatWhole(mail.broadcastsSent) },
          { label: "Mailboxes", value: formatWhole(mail.mailboxes) },
          {
            label: "Mail domains",
            value: formatWhole(mail.verifiedMailDomains),
            hint: "Verified",
          },
        ]}
        title="Mail"
      />

      <Section
        description="Postgres databases across every account"
        icon={Database}
        stats={[
          { label: "Databases", value: formatWhole(databases.count) },
          {
            label: "Storage used",
            value: formatBytes(databases.storageBytes),
            hint: "As last measured",
          },
          {
            label: "Read-only",
            value: formatWhole(databases.readOnly),
            hint: "Over a limit or add-on off",
            tone: databases.readOnly > 0 ? "warn" : "default",
          },
        ]}
        title="Databases"
      />

      <Section
        description="Email verification, two-factor and how people sign in"
        icon={ShieldCheck}
        stats={[
          {
            label: "Verified emails",
            value: formatWhole(identity.verifiedUsers),
            hint: share(identity.verifiedUsers, identity.totalUsers),
          },
          {
            label: "Unverified",
            value: formatWhole(identity.totalUsers - identity.verifiedUsers),
            tone:
              identity.totalUsers > identity.verifiedUsers ? "warn" : "default",
          },
          {
            label: "Two-factor on",
            value: formatWhole(identity.usersWith2fa),
            hint: share(identity.usersWith2fa, identity.totalUsers),
          },
          {
            label: "Signed-in sessions",
            value: formatWhole(identity.activeSessions),
            hint: "Not yet expired",
          },
        ]}
        title="Sign-in and security"
      >
        {identity.providerCounts.length > 0 ? (
          <p className="mt-3 text-[12.5px] text-muted-foreground">
            Sign-in methods:{" "}
            {identity.providerCounts
              .map(
                (entry) =>
                  `${providerLabel(entry.provider)} ${formatWhole(entry.count)} (${shareOf(entry.count, credentialTotal).toFixed(0)}%)`,
              )
              .join(" · ")}
          </p>
        ) : null}
      </Section>
    </div>
  );
}

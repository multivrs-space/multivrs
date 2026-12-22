import "server-only";
import type { EnvironmentTarget } from "@/features/dashboard/types/environment-variable.types";
import type { ProjectConnections } from "@/features/dashboard/types/project-connections.types";
import { authServiceConfigured } from "@/lib/auth-apps/admin-client";
import { connectionString } from "@/lib/databases/postgres-server";
import { prisma } from "@/lib/prisma";
import {
  type ProjectAuthApp,
  projectAuthApp,
  saveAuthKeysToProject,
  updateAuthAppSettings,
} from "@/lib/services/auth-app.service";
import {
  getAuthEmailSender,
  removeAuthEmailSender,
  saveAuthEmailSender,
} from "@/lib/services/auth-email.service";
import { decryptEnvironmentValue } from "@/lib/services/environment-crypto.service";
import { saveEnvironmentVariable } from "@/lib/services/environment-variable.service";
import { logWarning } from "@/lib/services/logger.service";
import {
  createCredential,
  deleteCredential,
} from "@/lib/services/mail-credential.service";
import { createMailbox } from "@/lib/services/mail-resource.service";
import { createNotification } from "@/lib/services/notification.service";
import { getProject } from "@/lib/services/project.service";
import {
  DATABASE_INCLUDE,
  loginOf,
} from "@/lib/services/project-database.service";
import { projectUrl } from "@/lib/services/serve.service";

/** Where our packages finish a sign-in, on any site. */
const CALLBACK_PATH = "/api/auth/callback";
const MAIL_KEY = "MULTIVRS_API_KEY";
const PROJECT_KEY = "MULTIVRS_PROJECT_KEY";
const MAIL_PERMISSIONS = ["mail.send", "mail.read"];

/** What someone asked to connect. Nothing else in the project is touched. */
interface Joined {
  authAppId?: string;
  databaseId?: string;
  /** The project `databaseId` came from, whose Auth app it may trust. */
  databaseLeft?: string | null;
  mail?: "domain" | "mailbox";
  /** A website domain. */
  hostname?: string;
}

/**
 * Connect one thing to the rest of its project, once someone said yes to it:
 * keys and connection strings in its variables, Auth's sign-ins trusted by
 * databases, domains allowed in Auth, and Auth's emails from the project's
 * mailbox. Only fills what is empty: a choice someone made is never changed.
 * Never throws, since whatever joined is already saved.
 */
export async function connectProject(
  userId: string,
  projectId: string,
  joined: Joined,
): Promise<ProjectConnections> {
  const connected: string[] = [];
  const skipped: string[] = [];
  const step = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      logWarning("projects.not_connected", error);
    }
  };
  let project: Awaited<ReturnType<typeof getProject>>;
  let auth: ProjectAuthApp | null = null;
  try {
    project = await getProject(userId, projectId, "update");
  } catch (error) {
    logWarning("projects.not_connected", error);
    return { connected, project: null, skipped };
  }
  if (authServiceConfigured()) {
    await step(async () => {
      auth = await projectAuthApp(userId, project, joined.authAppId);
    });
  }
  const app = auth as ProjectAuthApp | null;

  if (app && joined.authAppId && app.id !== joined.authAppId) {
    skipped.push(
      `This project already uses ${app.name} for sign-in, so nothing was switched over`,
    );
  } else if (app && joined.authAppId) {
    await step(async () => {
      const result = await saveAuthKeysToProject(userId, app.id);
      if (result === "saved") connected.push("Auth keys");
      if (result === "taken") {
        skipped.push(
          "Auth keys: this project already has another Auth app's keys",
        );
      }
      if (result === "failed") {
        skipped.push("Auth keys: they couldn't be saved to its variables");
      }
    });
  }
  if (joined.databaseId) {
    const { databaseId } = joined;
    await step(async () => {
      const key = await saveDatabaseUrl(userId, projectId, databaseId);
      if (key) connected.push(`Database connection, as ${key}`);
    });
  }
  const authJoined = app?.id === joined.authAppId;
  if (app && (authJoined || joined.databaseId)) {
    await step(async () => {
      if (joined.databaseId && joined.databaseLeft) {
        await forgetOldApp(userId, joined.databaseLeft, joined.databaseId);
      }
      if (await trustSignIns(projectId, app, joined.databaseId)) {
        connected.push("Database rules know who is signed in");
      }
      for (const name of await trustingOthers(
        projectId,
        app,
        joined.databaseId,
      )) {
        skipped.push(
          `Database ${name}: its rules trust another sign-in. Change it on its API page`,
        );
      }
    });
  }
  if (app && (authJoined || joined.hostname)) {
    await step(async () => {
      if (await allowAddresses(userId, project, app, joined.hostname)) {
        connected.push("Sign-in on the project's addresses");
      }
    });
  }
  if (app && (authJoined || joined.mail)) {
    await step(async () => {
      const from = await sendFromMailbox(
        userId,
        projectId,
        app,
        joined.mail !== "mailbox",
      );
      if (from) connected.push(`Auth emails come from ${from}`);
    });
  }
  if (joined.mail) {
    await step(async () => {
      if (await saveMailKey(userId, project, joined.mail === "domain")) {
        connected.push(`Mail key, as ${MAIL_KEY}`);
      }
    });
  }
  return { connected, project: project.name, skipped };
}

/** Save a database's connection string, under the first free name. */
async function saveDatabaseUrl(
  userId: string,
  projectId: string,
  databaseId: string,
): Promise<string | null> {
  const row = await prisma.projectDatabase.findFirst({
    where: { id: databaseId, productionId: null, projectId },
    include: DATABASE_INCLUDE,
  });
  if (!row || row.environmentKey) return null;
  const own = `${row.name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_DATABASE_URL`;
  const names = ["DATABASE_URL", /^\d/.test(own) ? `DB_${own}` : own];
  const taken = new Set(
    (
      await prisma.environmentVariable.findMany({
        where: { key: { in: names }, projectId },
        select: { key: true },
      })
    ).map(({ key }) => key),
  );
  const key = names.find((name) => !taken.has(name));
  if (!key) return null;
  // Production's data stays off people's computers once there's a
  // Development database to use there.
  const targets: EnvironmentTarget[] = row.development
    ? ["preview", "production"]
    : ["development", "preview", "production"];
  await saveEnvironmentVariable(userId, projectId, {
    key,
    targets,
    value: connectionString(loginOf(row)),
  });
  await prisma.projectDatabase.update({
    where: { id: row.id },
    data: { environmentKey: key },
  });
  return key;
}

/** Let database rules know Auth's users, each environment with its own. */
async function trustSignIns(
  projectId: string,
  app: ProjectAuthApp,
  databaseId?: string,
): Promise<boolean> {
  let count = 0;
  for (const side of [
    { ...app, environment: "production" },
    ...(app.development
      ? [{ ...app.development, environment: "development" }]
      : []),
  ]) {
    const changed = await prisma.projectDatabase.updateMany({
      where: {
        apiAudience: null,
        apiIssuer: null,
        environment: side.environment,
        projectId,
        ...oneDatabase(databaseId),
      },
      data: { apiAudience: side.id, apiIssuer: side.issuer },
    });
    count += changed.count;
  }
  return count > 0;
}

/** Both sides of one database, or every database without an id. */
const oneDatabase = (id?: string) =>
  id ? { OR: [{ id }, { productionId: id }] } : {};

/** Databases whose rules were set to someone else's sign-ins. */
async function trustingOthers(
  projectId: string,
  app: ProjectAuthApp,
  databaseId?: string,
) {
  const ours = [app.id, ...(app.development ? [app.development.id] : [])];
  const rows = await prisma.projectDatabase.findMany({
    where: {
      apiAudience: { not: null, notIn: ours },
      projectId,
      ...oneDatabase(databaseId),
    },
    distinct: ["name"],
    select: { name: true },
  });
  return rows.map(({ name }) => name);
}

/** A moved database stops trusting the Auth app of the project it left. */
async function forgetOldApp(
  userId: string,
  leftProjectId: string,
  databaseId: string,
) {
  const left = await getProject(userId, leftProjectId, "read");
  const old = await projectAuthApp(userId, left);
  if (!old) return;
  await prisma.projectDatabase.updateMany({
    where: {
      apiAudience: {
        in: [old.id, ...(old.development ? [old.development.id] : [])],
      },
      OR: [{ id: databaseId }, { productionId: databaseId }],
    },
    data: { apiAudience: null, apiIssuer: null },
  });
}

/**
 * Let Production's sign-ins return to the project's own domains. Not to its
 * Multivrs address: nothing reserves that name for this account alone.
 */
async function allowAddresses(
  userId: string,
  project: { address?: string; id: string },
  app: ProjectAuthApp,
  hostname?: string,
): Promise<boolean> {
  const domains = await prisma.domain.findMany({
    where: { hostname, projectId: project.id, verified: true },
    select: { hostname: true },
  });
  // Its own address is asked for with the app, not with one domain.
  const own = !hostname && project.address ? projectUrl(project.address) : null;
  const wanted = [
    ...domains.map(({ hostname }) => `https://${hostname}`),
    ...(own ? [own] : []),
  ].map((site) => `${site}${CALLBACK_PATH}`);
  const missing = wanted.filter((url) => !app.redirectUrls.includes(url));
  if (!missing.length) return false;
  await updateAuthAppSettings(userId, app.id, {
    allowed_redirect_urls: [...app.redirectUrls, ...missing],
  });
  return true;
}

/** A mailbox made for sending, on a domain that works. */
function sendingMailbox(projectId: string) {
  return prisma.mailbox.findFirst({
    where: {
      domain: { status: "verified" },
      kind: { in: ["no-reply", "sending"] },
      projectId,
      status: "active",
    },
    // "no-reply" before "sending".
    orderBy: [{ kind: "asc" }, { createdAt: "asc" }],
    select: { address: true },
  });
}

/** The mailbox to send from; `make` one if the project only has a domain. */
async function sendingAddress(
  userId: string,
  projectId: string,
  name: string,
  make: boolean,
): Promise<string | null> {
  const mailbox = await sendingMailbox(projectId);
  if (mailbox || !make) return mailbox?.address ?? null;
  const domain = await prisma.mailDomain.findFirst({
    where: { projectId, status: "verified" },
    orderBy: { createdAt: "asc" },
    select: { domain: true },
  });
  if (!domain) return null;
  const made = await createMailbox(userId, {
    address: `no-reply@${domain.domain}`,
    kind: "no-reply",
    name: name.slice(0, 120),
    projectId,
  });
  return made.address;
}

/** Send Auth's emails from the project's mailbox, unless a server is set. */
async function sendFromMailbox(
  userId: string,
  projectId: string,
  app: ProjectAuthApp,
  makeMailbox: boolean,
): Promise<string | null> {
  if ((await getAuthEmailSender(userId, app.id)).sender) return null;
  const address = await sendingAddress(
    userId,
    projectId,
    app.name,
    makeMailbox,
  );
  if (!address) return null;
  const { connection, credential, secret } = await createCredential(userId, {
    kind: "smtp",
    mode: "live",
    name: `${app.name} sign-in emails`.slice(0, 120),
    permissions: MAIL_PERMISSIONS,
    projectId,
  });
  try {
    if (!connection) return null;
    await saveAuthEmailSender(userId, app.id, {
      from_address: address,
      host: connection.host,
      password: secret,
      port: connection.port,
      username: connection.username,
    });
  } catch (error) {
    await deleteCredential(userId, credential.id);
    throw error;
  }
  return address;
}

/** Give the project's code a key to send with, if it has none. */
async function saveMailKey(
  userId: string,
  project: { id: string; name: string },
  makeMailbox: boolean,
): Promise<boolean> {
  if (await hasVariable(project.id, MAIL_KEY)) return false;
  if (!(await sendingAddress(userId, project.id, project.name, makeMailbox))) {
    return false;
  }
  const { credential, secret } = await createCredential(userId, {
    kind: "api",
    mode: "live",
    name: `${project.name} deployments`.slice(0, 120),
    permissions: MAIL_PERMISSIONS,
    projectId: project.id,
  });
  try {
    await saveEnvironmentVariable(userId, project.id, {
      key: MAIL_KEY,
      targets: ["production"],
      value: secret,
    });
  } catch (error) {
    await deleteCredential(userId, credential.id);
    throw error;
  }
  return true;
}

async function hasVariable(projectId: string, key: string) {
  return Boolean(
    await prisma.environmentVariable.findUnique({
      where: { projectId_key: { key, projectId } },
      select: { id: true },
    }),
  );
}

/**
 * A key someone just made in a project, saved for its next production
 * deployment unless it already has one. Says whether it was.
 */
export async function saveKeyToProject(
  userId: string,
  projectId: string,
  kind: "mail" | "project",
  value: string,
): Promise<boolean> {
  const key = kind === "mail" ? MAIL_KEY : PROJECT_KEY;
  try {
    if (await hasVariable(projectId, key)) return false;
    await saveEnvironmentVariable(userId, projectId, {
      key,
      targets: ["production"],
      value,
    });
    return true;
  } catch (error) {
    logWarning("projects.key_not_saved", error);
    return false;
  }
}

/**
 * A Mail domain in a project started working while nobody was here: tell its
 * owner, since connecting it is theirs to choose.
 */
export async function offerMailDomain(domainId: string) {
  const domain = await prisma.mailDomain.findUnique({
    where: { id: domainId },
    select: {
      domain: true,
      project: { select: { name: true } },
      user: { select: { username: true } },
      userId: true,
    },
  });
  if (!domain?.project) return;
  await createNotification({
    href: domain.user.username
      ? `/${domain.user.username}/~/email/domains/${domainId}`
      : undefined,
    message: `${domain.domain} can send now. Open it to connect it to ${domain.project.name}.`,
    title: "Sending domain verified",
    type: "success",
    userId: domain.userId,
  });
}

/**
 * An Auth app is leaving a project: its keys go from the variables, and it
 * stops sending from that project's mailbox. The running deployment keeps
 * the keys it has until the next one.
 */
export async function disconnectAuthApp(
  userId: string,
  projectId: string,
  appId: string,
) {
  try {
    const rows = await prisma.environmentVariable.findMany({
      where: { key: { startsWith: "MULTIVRS_AUTH_" }, projectId },
    });
    const id = rows.find(({ key }) => key === "MULTIVRS_AUTH_CLIENT_ID");
    if (id && decryptEnvironmentValue(id) === appId) {
      await prisma.environmentVariable.deleteMany({
        where: {
          key: {
            in: [
              "MULTIVRS_AUTH_CLIENT_ID",
              "MULTIVRS_AUTH_ISSUER",
              "MULTIVRS_AUTH_SECRET_KEY",
            ],
          },
          projectId,
        },
      });
    }
    await dropSender(userId, projectId, appId);
  } catch (error) {
    logWarning("projects.not_disconnected", error);
  }
}

/** Mail is leaving a project: Auth's emails there use our address again. */
export async function disconnectMail(
  userId: string,
  projectId: string,
  from: string,
) {
  if (!authServiceConfigured()) return;
  try {
    const project = await getProject(userId, projectId, "update");
    const app = await projectAuthApp(userId, project);
    if (app) await dropSender(userId, projectId, app.id, from);
  } catch (error) {
    logWarning("projects.not_disconnected", error);
  }
}

/** Remove a sender we connected ourselves; one typed in by hand stays. */
async function dropSender(
  userId: string,
  projectId: string,
  appId: string,
  /** Only one sending from this: an address, or "@domain". */
  from?: string,
) {
  const { sender } = await getAuthEmailSender(userId, appId);
  if (!sender?.username.startsWith("mlv_")) return;
  if (from && !sender.from_address.endsWith(from)) return;
  const credential = await prisma.mailCredential.findFirst({
    where: { id: sender.username.slice("mlv_".length), projectId },
    select: { id: true },
  });
  if (!credential) return;
  await removeAuthEmailSender(userId, appId);
  await deleteCredential(userId, credential.id);
}

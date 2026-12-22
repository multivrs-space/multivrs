/**
 * The control-plane API contract — single source of truth for the wire shapes
 * of Project / Deployment / Domain and their create-inputs. Both the typed
 * client and the `apps/web` API routes import these schemas, so request
 * validation and response parsing can never drift apart.
 *
 * Timestamps are ISO strings over the wire (JSON has no Date).
 */
import { FRAMEWORK_IDS, RENDER_MODES, RUNTIMES } from "@multivrs/config";
import { z } from "zod";

export const DEPLOYMENT_STATUSES = ["queued", "building", "ready", "error", "canceled"] as const;
export type DeploymentStatus = (typeof DEPLOYMENT_STATUSES)[number];
export const DEPLOYMENT_TARGETS = ["preview", "production"] as const;
export type DeploymentTarget = (typeof DEPLOYMENT_TARGETS)[number];

const repositoryUrlSchema = z.url().refine((value) => {
  const url = new URL(value);
  return url.protocol === "https:" && url.hostname === "github.com";
}, "repoUrl must be an HTTPS GitHub repository URL");

const repositoryPathSchema = z
  .string()
  .max(500)
  .refine((value) => {
    const segments = value.split("/");
    return !value.startsWith("/") && !segments.includes("..");
  }, "path must stay inside the repository");

const commandSchema = z.string().max(2_000);

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const projectSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  /** Its name under the deployment domain, unique across accounts. */
  address: z.string().optional(),
  framework: z.enum(FRAMEWORK_IDS).nullable(),
  repositoryUrl: repositoryUrlSchema.nullable(),
  /** Build settings repository builds use unless a deploy names its own. Null: detected. */
  rootDirectory: repositoryPathSchema.nullable().default(null),
  installCommand: commandSchema.nullable().default(null),
  buildCommand: commandSchema.nullable().default(null),
  outputDirectory: repositoryPathSchema.nullable().default(null),
  ownerId: z.string(),
  organizationId: z.string().nullable(),
  productionDeploymentId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Project = z.infer<typeof projectSchema>;

export const createProjectInputSchema = z.object({
  name: z.string().min(1).max(100),
  slug: z.string().min(1).max(100).regex(SLUG_PATTERN, "slug must be kebab-case").optional(),
  framework: z.enum(FRAMEWORK_IDS).nullable().optional(),
  repositoryUrl: repositoryUrlSchema.optional(),
  /** Left out or null: detected. A blank import field is sent as null. */
  rootDirectory: repositoryPathSchema.nullable().optional(),
  installCommand: commandSchema.nullable().optional(),
  buildCommand: commandSchema.nullable().optional(),
  outputDirectory: repositoryPathSchema.nullable().optional(),
  organizationId: z.string().uuid().optional(),
  /** Username of the account to create it in; your own by default. Needs a team role there. */
  account: z.string().min(1).max(100).optional(),
});
export type CreateProjectInput = z.infer<typeof createProjectInputSchema>;

export const updateProjectInputSchema = z.object({
  framework: z.enum(FRAMEWORK_IDS).nullable(),
  name: z.string().trim().min(1).max(100),
  repositoryUrl: repositoryUrlSchema.nullable().optional(),
  /** Left out: unchanged. Null or blank: back to detected. */
  rootDirectory: repositoryPathSchema.nullable().optional(),
  installCommand: commandSchema.nullable().optional(),
  buildCommand: commandSchema.nullable().optional(),
  outputDirectory: repositoryPathSchema.nullable().optional(),
});
export type UpdateProjectInput = z.infer<typeof updateProjectInputSchema>;

export const deploymentSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  status: z.enum(DEPLOYMENT_STATUSES),
  target: z.enum(DEPLOYMENT_TARGETS).default("preview"),
  renderMode: z.enum(RENDER_MODES).nullable(),
  commitSha: z.string().nullable(),
  branch: z.string().nullable(),
  artifactHash: z.string().nullable(),
  url: z.string().nullable(),
  startedAt: z.string().nullable().optional(),
  finishedAt: z.string().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Deployment = z.infer<typeof deploymentSchema>;

export const createDeploymentInputSchema = z.object({
  branch: z.string().min(1).max(255).optional(),
  commitSha: z.string().min(1).max(255).optional(),
  renderMode: z.enum(RENDER_MODES).optional(),
  target: z.enum(DEPLOYMENT_TARGETS).default("preview"),
  repoUrl: repositoryUrlSchema.optional(),
  rootDirectory: repositoryPathSchema.optional(),
  buildCommand: commandSchema.optional(),
  installCommand: commandSchema.optional(),
  outputDirectory: repositoryPathSchema.optional(),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(20_000)).optional(),
});
export type CreateDeploymentInput = z.infer<typeof createDeploymentInputSchema>;

export const buildJobSchema = z.object({
  deploymentId: z.string().regex(/^[a-z0-9][a-z0-9-_]{0,62}$/),
  projectId: z.string().min(1),
  apiUrl: z.url(),
  apiToken: z.string().startsWith("mvrs_"),
  /** The owning account, so its builds can share one warm build machine. */
  accountId: z.string().min(1).max(200).optional(),
  repositoryToken: z.string().min(1).optional(),
  framework: z.enum(FRAMEWORK_IDS).nullable(),
  input: createDeploymentInputSchema.extend({ repoUrl: repositoryUrlSchema }),
});
export type BuildJob = z.infer<typeof buildJobSchema>;

export const updateDeploymentStatusInputSchema = z.object({
  status: z.enum(["building", "error", "canceled"]),
  message: z.string().max(2_000).optional(),
});
export type UpdateDeploymentStatusInput = z.infer<typeof updateDeploymentStatusInputSchema>;

export const deploymentLogSchema = z.object({
  id: z.string(),
  deploymentId: z.string(),
  level: z.enum(["info", "warn", "error"]),
  message: z.string(),
  createdAt: z.string(),
});
export type DeploymentLog = z.infer<typeof deploymentLogSchema>;

export const createDeploymentLogInputSchema = z.object({
  level: z.enum(["info", "warn", "error"]).default("info"),
  message: z.string().min(1).max(20_000),
});
export type CreateDeploymentLogInput = z.infer<typeof createDeploymentLogInputSchema>;

const serveTargetSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("static") }),
  z.object({ type: z.literal("function"), function: z.string().min(1) }),
]);

export const buildOutputSchema = z.object({
  framework: z.enum(FRAMEWORK_IDS),
  staticDir: z.string(),
  functions: z.array(
    z.object({
      name: z.string().min(1),
      entrypoint: z.string().min(1),
      runtime: z.enum(RUNTIMES),
      renderMode: z.enum(RENDER_MODES).optional(),
    }),
  ),
  routes: z.array(
    z.object({
      src: z.string().min(1),
      target: serveTargetSchema,
    }),
  ),
});
export type BuildOutputInput = z.infer<typeof buildOutputSchema>;

const artifactFileMetadataSchema = z.object({
  path: z.string().min(1),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().nonnegative(),
});

export const artifactMetadataInputSchema = z.object({
  artifactHash: z.string().regex(/^[a-f0-9]{64}$/),
  target: z.enum(DEPLOYMENT_TARGETS).default("preview"),
  output: buildOutputSchema,
  files: z.array(artifactFileMetadataSchema).min(1),
  /**
   * The uploader can PUT straight to storage: absolute URLs with the headers
   * they were signed with, and no Multivrs token. Older CLIs leave it out.
   */
  directUploads: z.boolean().optional(),
});
export type ArtifactMetadataInput = z.infer<typeof artifactMetadataInputSchema>;

export const prepareArtifactResponseSchema = z.object({
  uploads: z.array(
    z.object({
      hash: z.string(),
      url: z.string(),
      /** Headers a direct upload must send exactly as given. */
      headers: z.record(z.string(), z.string()).optional(),
    }),
  ),
});
export type PrepareArtifactResponse = z.infer<typeof prepareArtifactResponseSchema>;

export const uploadDeploymentArtifactInputSchema = artifactMetadataInputSchema.extend({
  files: z.array(artifactFileMetadataSchema.extend({ contentsBase64: z.string() })).min(1),
});
export type UploadDeploymentArtifactInput = z.infer<typeof uploadDeploymentArtifactInputSchema>;

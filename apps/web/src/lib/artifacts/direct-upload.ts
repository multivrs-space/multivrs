import "server-only";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * Files bigger than this skip the control plane and go straight to R2. The
 * dashboard's host refuses request bodies over 4.5 MB, so a build file above
 * that can't pass through the blob route at all.
 */
export const DIRECT_UPLOAD_MIN_BYTES = 4 * 1024 * 1024;

const UPLOAD_URL_TTL_SECONDS = 15 * 60;
const CHECKSUM_HEADER = "x-amz-checksum-sha256";

export interface DirectBlobUpload {
  url: string;
  headers: Record<string, string>;
}

/** Direct uploads need R2; the local store has nowhere to sign a URL for. */
export function canUploadDirectly(): boolean {
  return process.env.MULTIVRS_ARTIFACT_STORE !== "local";
}

/**
 * A presigned PUT for one content-addressed blob. The SHA-256 is signed in, so
 * R2 itself refuses bytes that don't match the hash; the key is the one
 * `R2ArtifactStore` reads (`blobs/<hash>`).
 */
export async function directBlobUpload(
  hash: string,
  size: number,
): Promise<DirectBlobUpload> {
  const checksum = Buffer.from(hash, "hex").toString("base64");
  const url = await getSignedUrl(
    artifactBucketClient(),
    new PutObjectCommand({
      Bucket: requireEnv("R2_BUCKET_NAME"),
      Key: `blobs/${hash}`,
      ContentLength: size,
      ChecksumSHA256: checksum,
    }),
    {
      expiresIn: UPLOAD_URL_TTL_SECONDS,
      // Keep the checksum a signed header, so the uploader has to send it.
      unhoistableHeaders: new Set([CHECKSUM_HEADER]),
    },
  );
  return { url, headers: { [CHECKSUM_HEADER]: checksum } };
}

function artifactBucketClient(): S3Client {
  return new S3Client({
    credentials: {
      accessKeyId: requireEnv("R2_ACCESS_KEY_ID"),
      secretAccessKey: requireEnv("R2_SECRET_ACCESS_KEY"),
    },
    endpoint: requireEnv("R2_ENDPOINT"),
    forcePathStyle: true,
    region: "auto",
  });
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} environment variable is required`);
  return value;
}

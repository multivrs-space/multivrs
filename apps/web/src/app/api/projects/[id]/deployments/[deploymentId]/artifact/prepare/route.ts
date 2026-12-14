import { artifactMetadataInputSchema } from "@multivrs/client";
import { ConflictError } from "@multivrs/error-utils";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  canUploadDirectly,
  DIRECT_UPLOAD_MIN_BYTES,
  directBlobUpload,
} from "@/lib/artifacts/direct-upload";
import { createArtifactStore } from "@/lib/artifacts/store";
import { artifactFromMetadata } from "@/lib/artifacts/validation";
import { getDeployment } from "@/lib/services/deployment.service";

interface RouteParams {
  params: Promise<{ id: string; deploymentId: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const { id, deploymentId } = await params;
    const input = await parseBody(request, artifactMetadataInputSchema);
    const deployment = await getDeployment(userId, id, deploymentId);
    if (deployment.target !== input.target) {
      throw new ConflictError("Deployment target does not match upload target");
    }
    const artifact = artifactFromMetadata(input);
    const store = createArtifactStore();
    const sizes = new Map(artifact.files.map((file) => [file.hash, file.size]));
    const unique = [...sizes.keys()];
    const present = await Promise.all(unique.map((hash) => store.has(hash)));
    const direct = input.directUploads === true && canUploadDirectly();
    const uploads = await Promise.all(
      unique
        .filter((_, index) => !present[index])
        .map(async (hash) => {
          const size = sizes.get(hash) ?? 0;
          // Big files go straight to storage; the blob route can't take them.
          if (direct && size > DIRECT_UPLOAD_MIN_BYTES) {
            return { hash, ...(await directBlobUpload(hash, size)) };
          }
          return {
            hash,
            url: `/api/projects/${id}/deployments/${deploymentId}/artifact/blobs/${hash}`,
          };
        }),
    );
    return ok({ uploads });
  } catch (error) {
    return fail(error);
  }
}

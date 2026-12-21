/** Upload from the browser, straight to storage: the bytes skip your server. */

export interface UploadOptions {
  /** The route in your app that answers with `handleUpload`. */
  endpoint: string;
  /** Where you'd like it. Your server has the last word. The file's name when left out. */
  pathname?: string;
  /** How much has been sent, from 0 to 1. */
  onProgress?: (part: number) => void;
  signal?: AbortSignal;
}

export interface UploadedFile {
  pathname: string;
  size: number;
  contentType: string;
  visibility: "public" | "private";
  updatedAt: string;
}

export async function upload(file: File, options: UploadOptions): Promise<UploadedFile> {
  const { endpoint, onProgress, pathname, signal } = options;
  const prepared = await post<{
    uploadUrl: string;
    headers: Record<string, string>;
    ticket: string;
  }>(
    endpoint,
    { contentType: file.type, pathname: pathname ?? file.name, size: file.size },
    signal,
  );
  await send(file, prepared, onProgress, signal);
  return post(endpoint, { ticket: prepared.ticket }, signal);
}

async function post<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
    signal,
  });
  const answer = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (response.ok && answer) return answer;
  throw new Error(answer?.error ?? `The upload was refused (${response.status})`);
}

/** Only this older way of sending tells how far along it is. */
function send(
  file: File,
  { headers, uploadUrl }: { uploadUrl: string; headers: Record<string, string> },
  onProgress?: (part: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", uploadUrl);
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    request.upload.onprogress = ({ loaded, total }) => onProgress?.(total ? loaded / total : 0);
    request.onload = () =>
      request.status < 300
        ? resolve()
        : reject(new Error(`The file couldn't be sent (${request.status})`));
    request.onerror = () => reject(new Error("The file couldn't be sent. Check the connection."));
    request.onabort = () => reject(new DOMException("The upload was stopped", "AbortError"));
    if (signal?.aborted) return reject(new DOMException("The upload was stopped", "AbortError"));
    signal?.addEventListener("abort", () => request.abort(), { once: true });
    request.send(file);
  });
}

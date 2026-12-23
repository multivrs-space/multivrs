// Your users' files from SvelteKit: createStorage() for your server, and
// useUpload() for uploads straight from the browser. The key that opens
// everything is read from MULTIVRS_PROJECT_KEY, which only your server has.
export * from "@multivrs/storage";
export * from "@multivrs/storage/client";
export { type UseUpload, useUpload } from "@multivrs/svelte/storage";

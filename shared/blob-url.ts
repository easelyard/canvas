/** Where a browser reads stored content: its hash, then the filename that sets its type and name. */
export const blobUrl = (file: { hash: string; filename: string }) =>
  `/api/blobs/${file.hash}/${encodeURIComponent(file.filename)}`

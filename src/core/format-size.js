// A byte count as shown on the settings pages; '' for nothing.
const KB = 1024;
const MB = 1024 * KB;
const GB = 1024 * MB;

export function formatSize(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes < MB) return `${(bytes / KB).toFixed(1)} KB`;
  if (bytes < GB) return `${(bytes / MB).toFixed(1)} MB`;
  return `${(bytes / GB).toFixed(1)} GB`;
}

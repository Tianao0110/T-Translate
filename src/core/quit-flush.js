// Last-moment saves of a window. A job registered here runs when the page
// unloads and when the main process asks before quitting
// (electron/platform/quit-flush.js), which waits for the promises.

const jobs = new Set();
let wired = false;

function runJobs() {
  return Promise.allSettled([...jobs].map(async (job) => job()));
}

// Registers `job` (may return a promise); returns the function that removes it.
export function onQuitFlush(job) {
  if (!wired && typeof window !== 'undefined') {
    wired = true;
    window.addEventListener('beforeunload', runJobs);
    window.electron?.app?.onQuitFlush?.(runJobs);
  }
  jobs.add(job);
  return () => jobs.delete(job);
}

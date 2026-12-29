// A one-at-a-time queue: each job starts after the one before it settled,
// whether that one succeeded or not.

function createSerial() {
  let tail = Promise.resolve();
  return (job) => {
    const run = tail.then(job);
    tail = run.catch(() => {});
    return run;
  };
}

module.exports = { createSerial };

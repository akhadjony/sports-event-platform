/**
 * Runs `close` once on SIGTERM/SIGINT. If it does not finish within the grace period the process
 * exits non-zero rather than hanging, so the orchestrator can replace it.
 */
export function onShutdownSignal(
  close: (signal: NodeJS.Signals) => Promise<void>,
  options: { readonly gracePeriodMs: number; readonly log: (message: string) => void },
): void {
  let closing = false;
  const handle = (signal: NodeJS.Signals) => {
    if (closing) return;
    closing = true;
    options.log(`${signal} received, shutting down`);
    const deadline = setTimeout(() => {
      options.log(`shutdown exceeded ${options.gracePeriodMs} ms, exiting`);
      process.exit(1);
    }, options.gracePeriodMs);
    deadline.unref();
    close(signal).then(
      () => {
        clearTimeout(deadline);
        process.exit(0);
      },
      (error: unknown) => {
        options.log(`shutdown failed: ${String(error)}`);
        process.exit(1);
      },
    );
  };
  process.once('SIGTERM', handle);
  process.once('SIGINT', handle);
}

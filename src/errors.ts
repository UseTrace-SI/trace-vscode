export type TraceErrorKind = 'not-found' | 'not-initialized' | 'unsupported' | 'untrusted' | 'timeout' | 'failed';

/** A CLI failure with a kind the UI can turn into a next step. */
export class TraceCliError extends Error {
  constructor(message: string, readonly kind: TraceErrorKind, readonly detail?: string) {
    super(message);
    this.name = 'TraceCliError';
  }
}

/** Maps the CLI's stderr to a kind. The message stays the CLI's own text. */
export function classifyFailure(stderr: string): TraceErrorKind {
  if (/^trace is not initialized\b/m.test(stderr)) return 'not-initialized';
  if (/^(Error: )?unknown (command|flag|shorthand flag)\b/m.test(stderr)) return 'unsupported';
  return 'failed';
}

export function unsupportedMessage(missing: string, version?: string): string {
  const found = version ? ` (version ${version})` : '';
  return `This feature needs \`${missing}\`, which the installed Trace CLI${found} does not support. Update Trace to use it.`;
}

export function errorKind(error: unknown): TraceErrorKind | undefined {
  return error instanceof TraceCliError ? error.kind : undefined;
}

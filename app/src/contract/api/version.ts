/** After release, breaking changes ship as the next integer and run beside this one. */
export const API_VERSION = 1 as const;

/** Decimal `API_VERSION`. Sent on every call. */
export const API_VERSION_HEADER = "x-bottleneck-api-version";

/** Caller version (app, mod, or other client). Sent on every call. */
export const CLIENT_VERSION_HEADER = "x-bottleneck-client-version";

/**
 * Released contracts within one API version are additive only:
 * add fields and operations, and never rename, remove, or retype one.
 * Do not make an optional input required.
 * Clients ignore fields they do not recognize.
 * Before the first release, intentional breaking edits are allowed after review.
 */
export const API_COMPATIBILITY = "additive-only" as const;

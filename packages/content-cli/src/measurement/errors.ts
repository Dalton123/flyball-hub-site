export const measurementFixes = {
  GSC_UNAVAILABLE:'Check the local Search Console credentials and Python environment in FLYBALL_GSC_DIR (default ~/mcp-gsc), then retry.',
  GA4_UNAVAILABLE:'Set FLYBALL_GA4_PROPERTY_ID and point FLYBALL_GA4_CREDENTIALS or GOOGLE_APPLICATION_CREDENTIALS to an existing Google credential with GA4 property Viewer access and the analytics.readonly scope.',
  MEASUREMENT_SANITY_UNAVAILABLE:'Check read access to the published Sanity dataset, then retry.',
  MEASUREMENT_SITEMAP_UNAVAILABLE:'Check that the live sitemap is reachable, then retry.',
  MEASUREMENT_PLAN_INVALID:'Supply a readable plan JSON with slots, or weeks containing slots.',
  OUTCOMES_REFRESH_UNMATCHED:'Check the published refresh slot and Sanity revision date. A later edit can replace the recorded _updatedAt. Previously registered refresh dates stay in the ledger.',
  OUTCOMES_GSC_NOT_FINAL:'Retry collection when Search Console has final data.',
  OUTCOMES_PATH_NOT_LIVE:'Check whether the path was removed or renamed. The saved window has no metrics.',
  OUTCOMES_REGISTRATION_FAILED:'Check the outcomes ledger directory and use outcomes collect with --backfill if the publication predates the ledger.',
  OUTCOMES_LEDGER_MISSING:'Run outcomes collect with the same ledger directory, then retry the report.',
  OUTCOMES_LEDGER_INVALID:'Check that the outcomes ledger is readable and writable, or restore it from a known-good copy.',
  OUTCOMES_BUSY:'Wait for the other ledger operation to finish, then retry. Abandoned and expired locks are recovered automatically.',
};

export class MeasurementError extends Error {
  constructor(public code: keyof typeof measurementFixes, message: string) {
    super(message);
  }

  get next() {
    return measurementFixes[this.code];
  }
}

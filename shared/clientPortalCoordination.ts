export type ClientCoordinationCapability = {
  isActive: boolean;
  clientToken: string | null;
} | null | undefined;

/** Returns only the dedicated client-view route; never falls back to team or collaborator tokens. */
export function getClientCoordinationPath(
  enabled: boolean,
  sheet: ClientCoordinationCapability,
): string | null {
  if (!enabled || !sheet?.isActive || !sheet.clientToken) return null;
  return `/coordination/client/${encodeURIComponent(sheet.clientToken)}`;
}

/**
 * Which festival stage this page is for: ?stage=<id> in the address (each stage's QR code carries it).
 * Without it, the main stage. Every request and the live connection name the same stage.
 */
export const STAGE_ID = new URLSearchParams(location.search).get("stage") || "";

export function withStage(path: string): string {
  if (!STAGE_ID) return path;
  return `${path}${path.includes("?") ? "&" : "?"}stage=${encodeURIComponent(STAGE_ID)}`;
}

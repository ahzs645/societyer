import { createDeploymentSharePointAdapter, sharePointDeploymentConfigured } from "../storage/sharePointDeployment";

type Environment = Record<string, string | undefined>;
const CONNECTION_KEYS = ["TENANT_ID", "CLIENT_ID", "CLIENT_SECRET", "SITE_ID", "DRIVE_ID", "TRANSFER_HOSTS"] as const;

/** A separate read-only site connection, never the meeting/document writer. */
export function procurementSharePointEnvironment(env: Environment): Environment {
  return Object.fromEntries(CONNECTION_KEYS.map(key => [`SHAREPOINT_${key}`, env[`PROCUREMENT_SHAREPOINT_${key}`]]));
}

export function procurementSharePointConfigured(env: Environment): boolean {
  return sharePointDeploymentConfigured(procurementSharePointEnvironment(env));
}

export function createProcurementSharePointAdapter(env: Environment, request: typeof fetch = fetch) {
  return createDeploymentSharePointAdapter(procurementSharePointEnvironment(env), request);
}

/** Named readers are deployment secrets. Only the labels granted to a workspace reach settings. */
export function procurementReaderChoices(env: Environment, societyId: string): { id: string; label: string }[] {
  const choices = [{ id: "default", label: "Deployment SharePoint reader" }];
  const raw = env.PROCUREMENT_READER_PROFILES;
  if (!raw) return choices;
  const profiles: unknown = JSON.parse(raw);
  if (!Array.isArray(profiles)) throw new Error("Invalid procurement reader profiles.");
  for (const profile of profiles) {
    if (!profile || typeof profile.id !== "string" || !/^[A-Z][A-Z0-9_]{0,39}$/.test(profile.id) ||
        typeof profile.label !== "string" || !profile.label.trim() || !Array.isArray(profile.workspaces)) throw new Error("Invalid procurement reader profile.");
    if (profile.workspaces.includes(societyId) && sharePointDeploymentConfigured(readerEnvironment(env, profile.id))) {
      choices.push({ id: profile.id, label: profile.label });
    }
  }
  return choices;
}

function readerEnvironment(env: Environment, id: string): Environment {
  if (id === "default") return procurementSharePointEnvironment(env);
  return Object.fromEntries(CONNECTION_KEYS.map(key => [`SHAREPOINT_${key}`, env[`PROCUREMENT_READER_${id}_${key}`]]));
}

export function selectedProcurementReader(env: Environment, societyId: string, id: string) {
  if (id === "default") return createProcurementSharePointAdapter(env);
  if (!procurementReaderChoices(env, societyId).some(choice => choice.id === id)) throw new Error("This reader is unavailable.");
  return createDeploymentSharePointAdapter(readerEnvironment(env, id));
}

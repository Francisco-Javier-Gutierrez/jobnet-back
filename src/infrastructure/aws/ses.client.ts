import { SESClient } from "@aws-sdk/client-ses";
import { getEnv } from "../../config/env";

let sesClientSingleton: SESClient | null = null;

export function getSesClient(): SESClient {
  if (!sesClientSingleton) {
    const env = getEnv();
    sesClientSingleton = env.isOffline
      ? new SESClient({
          endpoint: "http://localhost:4565",
          region: "localhost",
          credentials: { accessKeyId: "local", secretAccessKey: "local" },
        })
      : new SESClient({ region: env.awsRegion });
  }
  return sesClientSingleton;
}

export function resetSesClientForTests(): void {
  sesClientSingleton = null;
}

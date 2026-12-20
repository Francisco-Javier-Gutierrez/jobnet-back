import { getFreshEnv } from "../../../config/env";
import { nowIso } from "../../../shared/time";

export function getHealthPayload(): {
  status: string;
  environment: string;
  timestamp: string;
} {
  return {
    status: "ok",
    environment: getFreshEnv().nodeEnv || "prod",
    timestamp: nowIso(),
  };
}

export function getRootPayload(): {
  name: string;
  status: string;
  version: string;
  architecture: string;
} {
  return {
    name: "JobNet Core API",
    status: "online",
    version: "2.0.0",
    architecture: "Express + AWS Lambda Serverless",
  };
}

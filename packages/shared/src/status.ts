export type ServiceState = "running" | "stopped" | "unhealthy";

export interface ServiceStatus {
  name: string;
  state: ServiceState;
  pid?: number;
  detail?: string;
}

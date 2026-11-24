export function verifyCommunityService(options: {
  request: (path: string, init: RequestInit) => Promise<Response>;
  origin: string;
  requiredFeatures?: string[];
  onCheck?: (name: string) => void;
}): Promise<{ protocolVersion: number; checks: number; passed: string[] }>;

import { handleSteps, type ApiRequest, type ApiResponse } from "./_lib/ai.js";

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  await handleSteps(req, res);
}

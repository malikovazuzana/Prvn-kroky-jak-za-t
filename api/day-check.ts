import { handleDayCheck, type ApiRequest, type ApiResponse } from "./_lib/ai.js";

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  await handleDayCheck(req, res);
}

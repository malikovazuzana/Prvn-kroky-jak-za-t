import { handleTranscribe, type ApiRequest, type ApiResponse } from "./_lib/ai.js";

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  await handleTranscribe(req, res);
}

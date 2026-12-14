import { handleHealth, type ApiRequest, type ApiResponse } from "./_lib/ai.js";

export default function handler(req: ApiRequest, res: ApiResponse): void {
  handleHealth(req, res);
}

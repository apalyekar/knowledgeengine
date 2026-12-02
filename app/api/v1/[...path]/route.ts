import { apiErrorResponse } from "@/lib/api/errors";
import { API_ERRORS } from "@/lib/copy/api";

/** Unknown /api/v1 addresses answer JSON like every other API error, not an HTML page. */
const notFound = async () => apiErrorResponse(404, "not_found", API_ERRORS.notFound);

export const GET = notFound;
export const POST = notFound;

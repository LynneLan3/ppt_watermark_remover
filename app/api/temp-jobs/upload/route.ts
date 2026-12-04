import { apiError, apiOk } from "@/lib/server/api/responses";
import { validatePdfUpload } from "@/lib/server/api/upload-validation";
import { validatePdfContent } from "@/lib/server/api/pdf-content-validation";
import { acquireConcurrency, enforceRateLimit } from "@/lib/server/api/rate-limit";
import { toInternalErrorMessage } from "@/lib/server/errors/classify";
import { createJobWithUpload } from "@/lib/server/jobs/service";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const rate = enforceRateLimit(request, "upload");
  if (!rate.ok) {
    return apiError({
      httpStatus: 429,
      code: "rate_limited",
      message: "Too many upload attempts. Please retry shortly.",
      headers: { "retry-after": String(rate.retryAfterSeconds) },
    });
  }

  const slot = acquireConcurrency("upload");
  if (!slot.ok) {
    return apiError({
      httpStatus: 429,
      code: "rate_limited",
      message: "Too many concurrent uploads. Please retry shortly.",
    });
  }

  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return apiError({
        httpStatus: 400,
        code: "validation_error",
        message: "file is required",
      });
    }
    const metadataValidation = validatePdfUpload(file);
    if (!metadataValidation.ok) {
      return apiError({
        httpStatus: 400,
        code: metadataValidation.code,
        message: metadataValidation.message,
      });
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    const contentValidation = validatePdfContent(bytes);
    if (!contentValidation.ok) {
      return apiError({
        httpStatus: 400,
        code: contentValidation.code,
        message: contentValidation.message,
      });
    }

    const job = await createJobWithUpload({
      originalFilename: file.name,
      fileBytes: bytes,
    });

    return apiOk({
      status: job.status,
      message: "Upload accepted and temporary job created.",
      job,
      data: {
        jobId: job.jobId,
        originalFilename: job.originalFilename,
      },
    });
  } catch (error) {
    return apiError({
      httpStatus: 500,
      code: "internal_error",
      message: toInternalErrorMessage(error),
    });
  } finally {
    slot.release();
  }
}

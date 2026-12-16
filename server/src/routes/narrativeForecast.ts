import { Router } from "express";
import { z } from "zod";
import type { ApiResponse } from "@ai-novel/shared/types/api";
import {
  NARRATIVE_FORECAST_BRANCH_COUNT_MAX,
  NARRATIVE_FORECAST_BRANCH_COUNT_MIN,
  NARRATIVE_FORECAST_HORIZON_MAX,
  NARRATIVE_FORECAST_HORIZON_MIN,
  type GenerateNarrativeForecastRequest,
} from "@ai-novel/shared/types/narrativeForecast";
import { llmProviderSchema } from "../llm/providerSchema";
import { validate } from "../middleware/validate";
import { narrativeForecastService } from "../modules/narrativeForecast";

const router = Router();

const listQuerySchema = z.object({
  novelId: z.string().trim().min(1),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

const idParamsSchema = z.object({ id: z.string().trim().min(1) });

const generateSchema = z.object({
  novelId: z.string().trim().min(1),
  divergence: z.string().trim().min(1).max(600),
  branchCount: z.number().int().min(NARRATIVE_FORECAST_BRANCH_COUNT_MIN).max(NARRATIVE_FORECAST_BRANCH_COUNT_MAX),
  horizon: z.number().int().min(NARRATIVE_FORECAST_HORIZON_MIN).max(NARRATIVE_FORECAST_HORIZON_MAX),
  baseChapter: z.number().int().min(0),
  provider: llmProviderSchema.optional(),
  model: z.string().trim().optional(),
  temperature: z.number().min(0).max(2).optional(),
}).strict();

function ok<T>(data: T, message?: string): ApiResponse<T> {
  return { success: true, data, message };
}

router.get("/", async (req, res, next) => {
  try {
    const query = listQuerySchema.parse(req.query);
    res.json(ok(await narrativeForecastService.list(query)));
  } catch (error) {
    next(error);
  }
});

router.post("/", validate({ body: generateSchema }), async (req, res, next) => {
  try {
    const forecast = await narrativeForecastService.generate(
      req.body as GenerateNarrativeForecastRequest,
    );
    res.status(201).json(ok(forecast, "走向推演已生成。"));
  } catch (error) {
    next(error);
  }
});

router.delete("/:id", validate({ params: idParamsSchema }), async (req, res, next) => {
  try {
    const { id } = req.params as z.infer<typeof idParamsSchema>;
    await narrativeForecastService.remove(id);
    res.json(ok(true));
  } catch (error) {
    next(error);
  }
});

export default router;

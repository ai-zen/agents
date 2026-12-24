import { z } from "zod";

import {
  endpointRowSchema,
  imageModelRowSchema,
  textModelRowSchema,
} from "../../models/records.js";
import { borrowedSchema } from "../schema.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const endpointsResult = z.object({ endpoints: z.array(endpointRowSchema) });
const textModelsResult = z.object({ textModels: z.array(textModelRowSchema) });
const imageModelsResult = z.object({ imageModels: z.array(imageModelRowSchema) });

const idInput = z.object({ id: z.string() });
const endpointInput = z.object({ endpoint: borrowedSchema<Record<string, unknown>>() });
const endpointChangeInput = z.object({
  id: z.string(),
  change: borrowedSchema<Record<string, unknown>>(),
});
const textModelInput = z.object({ textModel: borrowedSchema<Record<string, unknown>>() });
const imageModelInput = z.object({ imageModel: borrowedSchema<Record<string, unknown>>() });
const modelChangeInput = z.object({
  id: z.string(),
  change: borrowedSchema<Record<string, unknown>>(),
});

export const modelsRoutes = {
  "models.endpoints.list": hostProcedure
    .input(z.void())
    .output(endpointsResult)
    .query(({ ctx }) => ({ endpoints: ctx.app.models.endpoints() })),
  "models.endpoints.create": hostProcedure
    .input(endpointInput)
    .output(endpointsResult)
    .mutation(async ({ input, ctx }) => ({
      endpoints: await ctx.app.models.createEndpoint(input.endpoint),
    })),
  "models.endpoints.update": hostProcedure
    .input(endpointChangeInput)
    .output(endpointsResult)
    .mutation(async ({ input, ctx }) => ({
      endpoints: await ctx.app.models.updateEndpoint(input.id, input.change),
    })),
  "models.endpoints.delete": hostProcedure
    .input(idInput)
    .output(endpointsResult)
    .mutation(async ({ input, ctx }) => ({
      endpoints: await ctx.app.models.removeEndpoint(input.id),
    })),
  "models.textModels.list": hostProcedure
    .input(z.void())
    .output(textModelsResult)
    .query(({ ctx }) => ({ textModels: ctx.app.models.textModels() })),
  "models.textModels.create": hostProcedure
    .input(textModelInput)
    .output(textModelsResult)
    .mutation(async ({ input, ctx }) => ({
      textModels: await ctx.app.models.createTextModel(input.textModel),
    })),
  "models.textModels.update": hostProcedure
    .input(modelChangeInput)
    .output(textModelsResult)
    .mutation(async ({ input, ctx }) => ({
      textModels: await ctx.app.models.updateTextModel(input.id, input.change),
    })),
  "models.textModels.delete": hostProcedure
    .input(idInput)
    .output(textModelsResult)
    .mutation(async ({ input, ctx }) => ({
      textModels: await ctx.app.models.removeTextModel(input.id),
    })),
  "models.textModels.reset": hostProcedure
    .input(idInput)
    .output(textModelsResult)
    .mutation(async ({ input, ctx }) => ({
      textModels: await ctx.app.models.resetTextModel(input.id),
    })),
  "models.imageModels.list": hostProcedure
    .input(z.void())
    .output(imageModelsResult)
    .query(({ ctx }) => ({ imageModels: ctx.app.models.imageModels() })),
  "models.imageModels.create": hostProcedure
    .input(imageModelInput)
    .output(imageModelsResult)
    .mutation(async ({ input, ctx }) => ({
      imageModels: await ctx.app.models.createImageModel(input.imageModel),
    })),
  "models.imageModels.update": hostProcedure
    .input(modelChangeInput)
    .output(imageModelsResult)
    .mutation(async ({ input, ctx }) => ({
      imageModels: await ctx.app.models.updateImageModel(input.id, input.change),
    })),
  "models.imageModels.delete": hostProcedure
    .input(idInput)
    .output(imageModelsResult)
    .mutation(async ({ input, ctx }) => ({
      imageModels: await ctx.app.models.removeImageModel(input.id),
    })),
  "models.imageModels.reset": hostProcedure
    .input(idInput)
    .output(imageModelsResult)
    .mutation(async ({ input, ctx }) => ({
      imageModels: await ctx.app.models.resetImageModel(input.id),
    })),
} as const satisfies HostRoutes;

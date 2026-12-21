import { z } from "zod";

import {
  endpointRowSchema,
  imageModelRowSchema,
  modelRowSchema,
} from "../../../modules/models/records.js";
import { borrowedSchema } from "../schema.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const endpointsResult = z.object({ endpoints: z.array(endpointRowSchema) });
const modelsResult = z.object({ models: z.array(modelRowSchema) });
const imageModelsResult = z.object({ imageModels: z.array(imageModelRowSchema) });

const idInput = z.object({ id: z.string() });
const endpointInput = z.object({ endpoint: borrowedSchema<Record<string, unknown>>() });
const endpointChangeInput = z.object({
  id: z.string(),
  change: borrowedSchema<Record<string, unknown>>(),
});
const modelInput = z.object({ model: borrowedSchema<Record<string, unknown>>() });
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
  "models.text.list": hostProcedure
    .input(z.void())
    .output(modelsResult)
    .query(({ ctx }) => ({ models: ctx.app.models.textModels() })),
  "models.text.create": hostProcedure
    .input(modelInput)
    .output(modelsResult)
    .mutation(async ({ input, ctx }) => ({
      models: await ctx.app.models.createTextModel(input.model),
    })),
  "models.text.update": hostProcedure
    .input(modelChangeInput)
    .output(modelsResult)
    .mutation(async ({ input, ctx }) => ({
      models: await ctx.app.models.updateTextModel(input.id, input.change),
    })),
  "models.text.delete": hostProcedure
    .input(idInput)
    .output(modelsResult)
    .mutation(async ({ input, ctx }) => ({
      models: await ctx.app.models.removeTextModel(input.id),
    })),
  "models.text.reset": hostProcedure
    .input(idInput)
    .output(modelsResult)
    .mutation(async ({ input, ctx }) => ({
      models: await ctx.app.models.resetTextModel(input.id),
    })),
  "models.image.list": hostProcedure
    .input(z.void())
    .output(imageModelsResult)
    .query(({ ctx }) => ({ imageModels: ctx.app.models.imageModels() })),
  "models.image.create": hostProcedure
    .input(modelInput)
    .output(imageModelsResult)
    .mutation(async ({ input, ctx }) => ({
      imageModels: await ctx.app.models.createImageModel(input.model),
    })),
  "models.image.update": hostProcedure
    .input(modelChangeInput)
    .output(imageModelsResult)
    .mutation(async ({ input, ctx }) => ({
      imageModels: await ctx.app.models.updateImageModel(input.id, input.change),
    })),
  "models.image.delete": hostProcedure
    .input(idInput)
    .output(imageModelsResult)
    .mutation(async ({ input, ctx }) => ({
      imageModels: await ctx.app.models.removeImageModel(input.id),
    })),
  "models.image.reset": hostProcedure
    .input(idInput)
    .output(imageModelsResult)
    .mutation(async ({ input, ctx }) => ({
      imageModels: await ctx.app.models.resetImageModel(input.id),
    })),
} as const satisfies HostRoutes;

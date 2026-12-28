import { z } from "zod";

import {
  endpointRowSchema,
  imageModelRowSchema,
  textModelRowSchema,
} from "../../models/records.js";
import { borrowedSchema } from "../schema.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const endpointsResult = z.object({ endpoints: z.array(endpointRowSchema) });
const endpointResult = z.object({ endpoint: endpointRowSchema });
const textModelsResult = z.object({ text_models: z.array(textModelRowSchema) });
const textModelResult = z.object({ textModel: textModelRowSchema });
const imageModelsResult = z.object({ image_models: z.array(imageModelRowSchema) });
const imageModelResult = z.object({ imageModel: imageModelRowSchema });
const changedResult = z.object({ changed: z.boolean() });

const endpointInput = z.object({ endpoint: borrowedSchema<Record<string, unknown>>() });
const endpointChangeInput = z.object({
  endpoint_id: z.string(),
  change: borrowedSchema<Record<string, unknown>>(),
});
const textModelInput = z.object({ textModel: borrowedSchema<Record<string, unknown>>() });
const imageModelInput = z.object({ imageModel: borrowedSchema<Record<string, unknown>>() });
const textModelChangeInput = z.object({
  text_model_id: z.string(),
  change: borrowedSchema<Record<string, unknown>>(),
});
const imageModelChangeInput = z.object({
  image_model_id: z.string(),
  change: borrowedSchema<Record<string, unknown>>(),
});

export const modelsRoutes = {
  "models.endpoints.list": hostProcedure
    .input(z.void())
    .output(endpointsResult)
    .query(({ ctx }) => ({ endpoints: ctx.app.models.endpoints() })),
  "models.endpoints.create": hostProcedure
    .input(endpointInput)
    .output(endpointResult)
    .mutation(async ({ input, ctx }) => ({
      endpoint: await ctx.app.models.createEndpoint(input.endpoint),
    })),
  "models.endpoints.update": hostProcedure
    .input(endpointChangeInput)
    .output(endpointResult)
    .mutation(async ({ input, ctx }) => ({
      endpoint: await ctx.app.models.updateEndpoint(input.endpoint_id, input.change),
    })),
  "models.endpoints.delete": hostProcedure
    .input(z.object({ endpoint_id: z.string() }))
    .output(changedResult)
    .mutation(async ({ input, ctx }) => ({ changed: (await ctx.app.models.removeEndpoint(input.endpoint_id)).changed })),
  "models.text_models.list": hostProcedure
    .input(z.void())
    .output(textModelsResult)
    .query(({ ctx }) => ({ text_models: ctx.app.models.text_models() })),
  "models.text_models.create": hostProcedure
    .input(textModelInput)
    .output(textModelResult)
    .mutation(async ({ input, ctx }) => ({
      textModel: await ctx.app.models.createTextModel(input.textModel),
    })),
  "models.text_models.update": hostProcedure
    .input(textModelChangeInput)
    .output(textModelResult)
    .mutation(async ({ input, ctx }) => ({
      textModel: await ctx.app.models.updateTextModel(input.text_model_id, input.change),
    })),
  "models.text_models.delete": hostProcedure
    .input(z.object({ text_model_id: z.string() }))
    .output(changedResult)
    .mutation(async ({ input, ctx }) => ({ changed: (await ctx.app.models.removeTextModel(input.text_model_id)).changed })),
  "models.text_models.reset": hostProcedure
    .input(z.object({ text_model_id: z.string() }))
    .output(textModelResult)
    .mutation(async ({ input, ctx }) => ({
      textModel: await ctx.app.models.resetTextModel(input.text_model_id),
    })),
  "models.image_models.list": hostProcedure
    .input(z.void())
    .output(imageModelsResult)
    .query(({ ctx }) => ({ image_models: ctx.app.models.image_models() })),
  "models.image_models.create": hostProcedure
    .input(imageModelInput)
    .output(imageModelResult)
    .mutation(async ({ input, ctx }) => ({
      imageModel: await ctx.app.models.createImageModel(input.imageModel),
    })),
  "models.image_models.update": hostProcedure
    .input(imageModelChangeInput)
    .output(imageModelResult)
    .mutation(async ({ input, ctx }) => ({
      imageModel: await ctx.app.models.updateImageModel(input.image_model_id, input.change),
    })),
  "models.image_models.delete": hostProcedure
    .input(z.object({ image_model_id: z.string() }))
    .output(changedResult)
    .mutation(async ({ input, ctx }) => ({ changed: (await ctx.app.models.removeImageModel(input.image_model_id)).changed })),
  "models.image_models.reset": hostProcedure
    .input(z.object({ image_model_id: z.string() }))
    .output(imageModelResult)
    .mutation(async ({ input, ctx }) => ({
      imageModel: await ctx.app.models.resetImageModel(input.image_model_id),
    })),
} as const satisfies HostRoutes;

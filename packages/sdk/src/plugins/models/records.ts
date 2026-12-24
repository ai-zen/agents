import { z } from "zod";

// 端点与模型的行是一整份文档（字段由方言与出厂目录定），这里只钉住 id，其余格子照原样过线。
export const endpointRowSchema = z.looseObject({ id: z.string() });

export const textModelRowSchema = z.looseObject({ id: z.string() });

export const imageModelRowSchema = z.looseObject({ id: z.string() });

export type EndpointRow = z.infer<typeof endpointRowSchema>;

export type TextModelRow = z.infer<typeof textModelRowSchema>;

export type ImageModelRow = z.infer<typeof imageModelRowSchema>;

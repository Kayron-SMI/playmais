import { z, ZodTypeAny } from 'zod';
import { badRequest } from './errors';

export function parse<T extends ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = issue.path.join('.');
    throw badRequest(field ? `${field}: ${issue.message}` : issue.message, 'VALIDATION');
  }
  return result.data;
}

export const uuid = z.string().uuid();
export const idParams = z.object({ id: uuid });

/** Texto "limpo": remove caracteres de controle e espaços nas pontas. */
export const cleanText = (max: number) =>
  z
    .string()
    .transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, '').trim())
    .pipe(z.string().max(max));

export const requiredText = (max: number) => cleanText(max).pipe(z.string().min(1, 'obrigatório'));

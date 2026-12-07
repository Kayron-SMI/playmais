export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string, code?: string) => new HttpError(400, msg, code);
export const unauthorized = (msg = 'Não autenticado') => new HttpError(401, msg, 'UNAUTHORIZED');
export const forbidden = (msg = 'Sem permissão para esta ação') => new HttpError(403, msg, 'FORBIDDEN');
export const notFound = (msg = 'Não encontrado') => new HttpError(404, msg, 'NOT_FOUND');
export const conflict = (msg: string, code?: string) => new HttpError(409, msg, code);

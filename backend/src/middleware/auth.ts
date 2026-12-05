import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { background } from '../lib/background';
import { resolveScope } from '../lib/scope';


export interface AuthRequest extends Request {
  /** Quién hace la petición. Es lo que se graba en toda escritura. */
  userId?: string;
  /**
   * Ids cuyos datos puede leer: él mismo, o todos los miembros de su hogar.
   * Las lecturas deben filtrar por esto, no por `userId`.
   */
  scope?: string[];
}

export async function authenticate(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Token requerido' });
    return;
  }

  const token = header.slice(7);

  // API token (formato fin_<64hex>)
  if (token.startsWith('fin_')) {
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    const apiToken = await prisma.apiToken.findUnique({ where: { tokenHash: hash } });
    if (!apiToken) {
      res.status(401).json({ error: 'API token inválido' });
      return;
    }
    // Actualizar lastUsedAt sin bloquear
    background(prisma.apiToken.update({ where: { id: apiToken.id }, data: { lastUsedAt: new Date() } }));
    req.userId = apiToken.userId;
    req.scope = await resolveScope(apiToken.userId);
    next();
    return;
  }

  // JWT de sesión
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET!) as { userId: string };
    req.userId = payload.userId;
    req.scope = await resolveScope(payload.userId);
    next();
  } catch {
    res.status(401).json({ error: 'Token inválido o expirado' });
  }
}

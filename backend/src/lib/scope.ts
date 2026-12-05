import { prisma } from '../lib/prisma';

/**
 * Resolución del alcance de lectura.
 *
 * La regla del hogar compartido:
 *
 *   LECTURAS   → todo el hogar. Un `where` de lectura usa `userId: { in: scope }`,
 *                así el presupuesto, los fondos y los informes agregan a los dos
 *                miembros y dan la foto real del dinero de la pareja.
 *   ESCRITURAS → personales. Siempre se graba `req.userId`, nunca el alcance, de
 *                modo que cada fila recuerda quién la creó y "quién pagó" sale
 *                gratis sin añadir columnas.
 *
 * Un usuario sin hogar tiene un alcance de un solo elemento: él mismo. Eso hace
 * que el cambio sea invisible para quien no comparta cuentas.
 */

/** Devuelve los ids de usuario cuyos datos puede leer este usuario. */
export async function resolveScope(userId: string): Promise<string[]> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { householdId: true },
  });

  if (!user?.householdId) return [userId];

  const members = await prisma.user.findMany({
    where: { householdId: user.householdId },
    select: { id: true },
  });

  // Si por cualquier motivo la consulta no devuelve al propio usuario, se añade:
  // nunca debe perder acceso a sus propios datos.
  const ids = members.map((m) => m.id);
  return ids.includes(userId) ? ids : [...ids, userId];
}

/**
 * Cláusula de propiedad para una lectura. Con un solo miembro genera
 * `{ userId: "..." }`, que es exactamente lo que había antes del hogar.
 */
export function ownerFilter(scope: string[]): { userId: string } | { userId: { in: string[] } } {
  return scope.length === 1 ? { userId: scope[0] } : { userId: { in: scope } };
}

/** Nombre legible de un miembro, para mostrar quién pagó. */
export function memberLabel(user: { displayName: string | null; email: string }): string {
  return user.displayName?.trim() || user.email.split('@')[0];
}

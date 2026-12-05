import { prisma } from '../lib/prisma';
import { resolveScope, ownerFilter } from '../lib/scope';
import { sendBudgetAlert } from './emailService';

/**
 * Comprueba los límites de gasto tras registrar una transacción.
 *
 * Con hogar compartido un límite es del hogar, no de una persona: el gasto se
 * suma entre los miembros y se avisa a todos. Si el café de uno agota el límite
 * de "Comida", el otro necesita saberlo antes de pedir la cena.
 *
 * `userId` es quien provocó la comprobación; el alcance se resuelve aquí porque
 * esto se llama en segundo plano, sin la petición HTTP a mano.
 */
export async function checkAlerts(userId: string, category: string): Promise<void> {
  const scope = await resolveScope(userId);
  const owner = ownerFilter(scope);

  const alerts = await prisma.alert.findMany({
    where: { ...owner, category, active: true },
  });

  if (alerts.length === 0) return;

  // Se avisa a todos los miembros: el límite es compartido.
  const recipients = await prisma.user.findMany({
    where: { id: { in: scope } },
    select: { email: true, pushToken: true },
  });

  if (recipients.length === 0) return;

  const shared = scope.length > 1;

  for (const alert of alerts) {
    const now = new Date();
    const periodStart =
      alert.period === 'weekly'
        ? new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay())
        : new Date(now.getFullYear(), now.getMonth(), 1);

    const { _sum } = await prisma.transaction.aggregate({
      where: { ...owner, category, date: { gte: periodStart } },
      _sum: { amount: true },
    });

    const total = _sum.amount ?? 0;
    const pct = Math.round((total / alert.limitAmount) * 100);

    if (pct < 80) continue;

    const exceeded = total >= alert.limitAmount;
    const suffix = shared ? ' (gasto del hogar)' : '';

    for (const recipient of recipients) {
      if (recipient.pushToken) {
        await sendPushNotification(recipient.pushToken, {
          title: exceeded ? `⚠️ Límite superado: ${category}` : `🔔 Alerta: ${category}`,
          body: exceeded
            ? `Gastaste $${total.toFixed(2)} de $${alert.limitAmount} (${pct}%)${suffix}`
            : `Llevas $${total.toFixed(2)} de $${alert.limitAmount} (${pct}%)${suffix}`,
        });
      }

      try {
        await sendBudgetAlert({
          to: recipient.email,
          category,
          total,
          limit: alert.limitAmount,
          pct,
          period: alert.period,
        });
      } catch (e) {
        console.error('[email] Error enviando alerta:', e);
      }
    }
  }
}

async function sendPushNotification(
  token: string,
  message: { title: string; body: string }
): Promise<void> {
  try {
    await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ to: token, sound: 'default', ...message }),
    });
  } catch (e) {
    console.error('[push] Error enviando notificación:', e);
  }
}

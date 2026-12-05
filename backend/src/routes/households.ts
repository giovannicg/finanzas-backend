import { Router, Response } from 'express';
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { memberLabel } from '../lib/scope';
import { writeLog } from '../services/logger';

const router = Router();

router.use(authenticate);

/** Días que vale un código de invitación. */
const INVITE_TTL_DAYS = 7;

/**
 * Código corto y legible por teléfono. Sin vocales ni caracteres que se
 * confunden (0/O, 1/I/L), para poder dictarlo sin equivocarse.
 */
function generateInviteCode(): string {
  const alphabet = '23456789BCDFGHJKMNPQRSTVWXZ';
  const bytes = crypto.randomBytes(8);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

/** GET /api/households/me — hogar actual, miembros e invitaciones vivas. */
router.get('/me', async (req: AuthRequest, res: Response): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { householdId: true, displayName: true, email: true },
  });

  if (!user?.householdId) {
    res.json({
      household: null,
      displayName: user?.displayName ?? null,
      members: [],
      invites: [],
    });
    return;
  }

  const [household, members, invites] = await Promise.all([
    prisma.household.findUnique({ where: { id: user.householdId } }),
    prisma.user.findMany({
      where: { householdId: user.householdId },
      select: { id: true, displayName: true, email: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.householdInvite.findMany({
      where: { householdId: user.householdId, acceptedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  res.json({
    household,
    displayName: user.displayName,
    members: members.map((m) => ({
      id: m.id,
      name: memberLabel(m),
      email: m.email,
      isYou: m.id === req.userId,
    })),
    invites: invites.map((i) => ({ id: i.id, code: i.code, expiresAt: i.expiresAt })),
  });
});

/** POST /api/households — crea el hogar y mete dentro a quien lo crea. */
router.post('/', async (req: AuthRequest, res: Response): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { householdId: true },
  });

  if (user?.householdId) {
    res.status(409).json({ error: 'Ya perteneces a un hogar' });
    return;
  }

  const name = req.body.name?.trim();
  if (!name) {
    res.status(400).json({ error: 'name es requerido' });
    return;
  }

  const household = await prisma.$transaction(async (tx) => {
    const created = await tx.household.create({ data: { name } });
    await tx.user.update({ where: { id: req.userId }, data: { householdId: created.id } });
    return created;
  });

  writeLog({
    type: 'AUTH',
    level: 'INFO',
    userId: req.userId,
    message: `Hogar creado: ${name}`,
    meta: { householdId: household.id },
  }).catch(() => {});

  res.status(201).json(household);
});

/** POST /api/households/invites — genera un código para compartir. */
router.post('/invites', async (req: AuthRequest, res: Response): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { householdId: true },
  });

  if (!user?.householdId) {
    res.status(400).json({ error: 'Primero crea un hogar' });
    return;
  }

  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + INVITE_TTL_DAYS);

  const invite = await prisma.householdInvite.create({
    data: {
      householdId: user.householdId,
      code: generateInviteCode(),
      createdById: req.userId!,
      expiresAt,
    },
  });

  res.status(201).json({ id: invite.id, code: invite.code, expiresAt: invite.expiresAt });
});

/**
 * POST /api/households/join — acepta una invitación.
 *
 * Unirse no mueve ni fusiona datos: cada fila conserva su `userId`. Lo único
 * que cambia es que, desde ya, las lecturas de los dos abarcan a ambos. Por eso
 * salir del hogar es igual de inocuo: no se pierde nada.
 */
router.post('/join', async (req: AuthRequest, res: Response): Promise<void> => {
  const code = req.body.code?.trim().toUpperCase();
  if (!code) {
    res.status(400).json({ error: 'code es requerido' });
    return;
  }

  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { householdId: true },
  });

  if (user?.householdId) {
    res.status(409).json({ error: 'Ya perteneces a un hogar. Sal de él antes de unirte a otro.' });
    return;
  }

  const invite = await prisma.householdInvite.findUnique({ where: { code } });

  if (!invite) {
    res.status(404).json({ error: 'Código no válido' });
    return;
  }
  if (invite.acceptedAt) {
    res.status(409).json({ error: 'Ese código ya se usó' });
    return;
  }
  if (invite.expiresAt < new Date()) {
    res.status(409).json({ error: 'Ese código ha caducado. Pide uno nuevo.' });
    return;
  }

  const household = await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: req.userId }, data: { householdId: invite.householdId } });
    await tx.householdInvite.update({
      where: { id: invite.id },
      data: { acceptedAt: new Date() },
    });
    return tx.household.findUnique({ where: { id: invite.householdId } });
  });

  writeLog({
    type: 'AUTH',
    level: 'INFO',
    userId: req.userId,
    message: `Se unió al hogar ${household?.name ?? invite.householdId}`,
    meta: { householdId: invite.householdId, inviteId: invite.id },
  }).catch(() => {});

  res.json(household);
});

/** DELETE /api/households/invites/:id — revoca un código sin usar. */
router.delete('/invites/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { householdId: true },
  });

  const invite = await prisma.householdInvite.findFirst({
    where: { id: req.params.id, householdId: user?.householdId ?? '' },
  });

  if (!invite) {
    res.status(404).json({ error: 'Invitación no encontrada' });
    return;
  }

  await prisma.householdInvite.delete({ where: { id: invite.id } });
  res.status(204).send();
});

/**
 * POST /api/households/leave — sale del hogar.
 *
 * No borra nada: los datos de cada uno siguen siendo suyos, solo deja de verse
 * lo del otro. El hogar vacío se elimina para no dejar basura.
 */
router.post('/leave', async (req: AuthRequest, res: Response): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { householdId: true },
  });

  if (!user?.householdId) {
    res.status(400).json({ error: 'No perteneces a ningún hogar' });
    return;
  }

  const householdId = user.householdId;

  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: req.userId }, data: { householdId: null } });

    const remaining = await tx.user.count({ where: { householdId } });
    if (remaining === 0) {
      await tx.household.delete({ where: { id: householdId } });
    }
  });

  writeLog({
    type: 'AUTH',
    level: 'WARN',
    userId: req.userId,
    message: 'Salió del hogar',
    meta: { householdId },
  }).catch(() => {});

  res.status(204).send();
});

/** PATCH /api/households/me/display-name — cómo apareces en "quién pagó". */
router.patch('/me/display-name', async (req: AuthRequest, res: Response): Promise<void> => {
  const displayName = req.body.displayName?.trim() || null;

  const user = await prisma.user.update({
    where: { id: req.userId },
    data: { displayName },
    select: { id: true, displayName: true, email: true },
  });

  res.json({ ...user, name: memberLabel(user) });
});

export default router;

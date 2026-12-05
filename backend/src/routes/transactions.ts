import { Router, Response } from 'express';
import { prisma } from '../lib/prisma';
import { background } from '../lib/background';
import { randomUUID } from 'crypto';
import ExcelJS from 'exceljs';
import { authenticate, AuthRequest } from '../middleware/auth';
import { checkAlerts } from '../services/alertChecker';
import { writeLog } from '../services/logger';
import { EXPENSE_TYPES } from '../services/budget';
import { categorize } from '../services/categorizer';
import { ownerFilter } from '../lib/scope';

const router = Router();

/** Formas de pago aceptadas. El atajo de efectivo manda "CASH". */
const PAYMENT_METHODS = ['CARD', 'CASH', 'TRANSFER', 'OTHER'];

router.use(authenticate);

// GET /api/transactions
router.get('/', async (req: AuthRequest, res: Response): Promise<void> => {
  const { category, expenseType, paymentMethod, from, to, page = '1', limit = '20' } = req.query;

  const where: Record<string, unknown> = { ...ownerFilter(req.scope!) };

  if (category) where.category = category;
  if (expenseType) where.expenseType = expenseType;
  if (paymentMethod) where.paymentMethod = paymentMethod;

  if (from || to) {
    where.date = {
      ...(from ? { gte: new Date(from as string) } : {}),
      ...(to ? { lte: new Date(to as string) } : {}),
    };
  }

  const skip = (parseInt(page as string) - 1) * parseInt(limit as string);

  const [transactions, total] = await Promise.all([
    prisma.transaction.findMany({
      where,
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      skip,
      take: parseInt(limit as string),
    }),
    prisma.transaction.count({ where }),
  ]);

  res.json({ transactions, total, page: parseInt(page as string) });
});

// POST /api/transactions
router.post('/', async (req: AuthRequest, res: Response): Promise<void> => {
  const {
    amount,
    merchant,
    cardLast4,
    date,
    installments,
    expenseType,
    paymentMethod,
  } = req.body;

  if (!amount || !merchant) {
    res.status(400).json({ error: 'amount y merchant son requeridos' });
    return;
  }

  if (expenseType && !(EXPENSE_TYPES as readonly string[]).includes(expenseType)) {
    res.status(400).json({ error: `expenseType debe ser uno de: ${EXPENSE_TYPES.join(', ')}` });
    return;
  }

  if (paymentMethod && !PAYMENT_METHODS.includes(paymentMethod)) {
    res.status(400).json({ error: `paymentMethod debe ser uno de: ${PAYMENT_METHODS.join(', ')}` });
    return;
  }

  // La categoría es opcional: así un atajo de iOS solo necesita mandar importe y
  // concepto, y el categorizador deduce el resto a partir del comercio.
  const category = req.body.category?.trim() || categorize(merchant);

  const type = expenseType ?? 'VARIABLE';
  const method = paymentMethod ?? 'CARD';

  const totalAmount = parseFloat(amount);
  const months = installments ? parseInt(installments) : 1;

  if (months > 1) {
    // Pago en cuotas: crear una transacción por cada mes
    const monthlyAmount = Math.round((totalAmount / months) * 100) / 100;
    const groupId = randomUUID();
    const startDate = date ? new Date(date) : new Date();

    const txData = Array.from({ length: months }, (_, i) => {
      const d = new Date(startDate);
      d.setMonth(d.getMonth() + i);
      return {
        userId: req.userId!,
        amount: monthlyAmount,
        merchant,
        cardLast4: cardLast4 || null,
        category,
        rawText: `Manual: ${merchant} (${i + 1}/${months})`,
        date: d,
        installments: months,
        installmentNumber: i + 1,
        installmentGroupId: groupId,
        expenseType: type,
        paymentMethod: method,
      };
    });

    await prisma.transaction.createMany({ data: txData });

    background(checkAlerts(req.userId!, category));

    writeLog({
      type: 'TRANSACTION',
      level: 'INFO',
      userId: req.userId,
      message: `Transacción en cuotas creada: ${merchant} $${totalAmount} (${months} meses)`,
      meta: { installmentGroupId: groupId, merchant, totalAmount, months, monthlyAmount, category },
    }).catch(() => {});

    res.status(201).json({ installmentGroupId: groupId, count: months, monthlyAmount, totalAmount });
    return;
  }

  // Pago normal (sin cuotas)
  const tx = await prisma.transaction.create({
    data: {
      userId: req.userId!,
      amount: totalAmount,
      merchant,
      cardLast4: cardLast4 || null,
      category,
      rawText: `Manual: ${merchant}`,
      date: date ? new Date(date) : new Date(),
      expenseType: type,
      paymentMethod: method,
    },
  });

  background(checkAlerts(req.userId!, category));

  writeLog({
    type: 'TRANSACTION',
    level: 'INFO',
    userId: req.userId,
    message: `Transacción creada: ${merchant} $${amount}`,
    meta: { transactionId: tx.id, merchant, amount, category },
  }).catch(() => {});

  res.status(201).json(tx);
});

// GET /api/transactions/summary
router.get('/summary', async (req: AuthRequest, res: Response): Promise<void> => {
  const { year, month } = req.query;

  const now = new Date();
  const y = parseInt((year as string) ?? now.getFullYear().toString());
  const m = parseInt((month as string) ?? (now.getMonth() + 1).toString());

  const start = new Date(y, m - 1, 1);
  const end = new Date(y, m, 1);

  // Category breakdown for the selected month
  const rows = await prisma.transaction.groupBy({
    by: ['category'],
    where: { ...ownerFilter(req.scope!), date: { gte: start, lt: end } },
    _sum: { amount: true },
    _count: { id: true },
    orderBy: { _sum: { amount: 'desc' } },
  });

  const totalSpent = rows.reduce((acc, r) => acc + (r._sum.amount ?? 0), 0);
  const transactionCount = rows.reduce((acc, r) => acc + r._count.id, 0);
  const topCategory = rows[0]?.category ?? null;

  // Colors from custom categories
  const customCats = await prisma.category.findMany({ where: ownerFilter(req.scope!) });
  const colorMap = new Map(customCats.map((c) => [c.name, c.color]));

  const DEFAULT_COLORS: Record<string, string> = {
    Comida: '#fb7185', Transporte: '#60a5fa', Entretenimiento: '#a78bfa',
    Salud: '#4ade80', Supermercado: '#facc15', Compras: '#f472b6',
    Servicios: '#38bdf8', Educación: '#fb923c', Viajes: '#2dd4bf', Otros: '#94a3b8',
  };

  const byCategory = rows.map((r) => ({
    category: r.category,
    color: colorMap.get(r.category) ?? DEFAULT_COLORS[r.category] ?? '#64748b',
    total: r._sum.amount ?? 0,
  }));

  // Alerts triggered (>=80% of limit)
  const alerts = await prisma.alert.findMany({
    where: { ...ownerFilter(req.scope!), active: true },
  });
  let alertsTriggered = 0;
  for (const alert of alerts) {
    const row = rows.find((r) => r.category === alert.category);
    const spent = row?._sum.amount ?? 0;
    if (alert.limitAmount > 0 && spent / alert.limitAmount >= 0.8) alertsTriggered++;
  }

  // 6-month spending trend
  const monthly: { month: string; total: number }[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(y, m - 1 - i, 1);
    const mStart = new Date(d.getFullYear(), d.getMonth(), 1);
    const mEnd = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    const agg = await prisma.transaction.aggregate({
      where: { ...ownerFilter(req.scope!), date: { gte: mStart, lt: mEnd } },
      _sum: { amount: true },
    });
    monthly.push({
      month: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
      total: agg._sum.amount ?? 0,
    });
  }

  res.json({ totalSpent, transactionCount, topCategory, alertsTriggered, byCategory, monthly });
});

// GET /api/transactions/export?month=4&year=2026
router.get('/export', async (req: AuthRequest, res: Response): Promise<void> => {
  const now = new Date();
  const y = parseInt((req.query.year as string) || now.getFullYear().toString());
  const m = parseInt((req.query.month as string) || (now.getMonth() + 1).toString());

  const start = new Date(y, m - 1, 1);
  const end   = new Date(y, m, 1);

  const txs = await prisma.transaction.findMany({
    where: { ...ownerFilter(req.scope!), date: { gte: start, lt: end } },
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
  });

  const MONTH_NAMES: Record<number, string> = {
    1: 'Enero', 2: 'Febrero', 3: 'Marzo', 4: 'Abril', 5: 'Mayo', 6: 'Junio',
    7: 'Julio', 8: 'Agosto', 9: 'Septiembre', 10: 'Octubre', 11: 'Noviembre', 12: 'Diciembre',
  };

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Finanzas App';
  const sheet = workbook.addWorksheet('Estado de cuenta');

  sheet.columns = [
    { key: 'date',     width: 14 },
    { key: 'merchant', width: 32 },
    { key: 'category', width: 20 },
    { key: 'card',     width: 14 },
    { key: 'amount',   width: 14 },
  ];

  // Title
  sheet.mergeCells('A1:E1');
  const title = sheet.getCell('A1');
  title.value = `Estado de cuenta — ${MONTH_NAMES[m]} ${y}`;
  title.font = { bold: true, size: 13, color: { argb: 'FF0F172A' } };
  title.alignment = { horizontal: 'center', vertical: 'middle' };
  sheet.getRow(1).height = 28;

  // Header
  const headerRow = sheet.addRow(['Fecha', 'Establecimiento', 'Categoría', 'Tarjeta', 'Monto']);
  headerRow.eachCell((cell) => {
    cell.font  = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill  = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  headerRow.height = 22;

  // Data
  for (const tx of txs) {
    const row = sheet.addRow([
      new Date(tx.date).toLocaleDateString('es-MX', { day: '2-digit', month: '2-digit', year: 'numeric' }),
      tx.merchant,
      tx.category,
      tx.cardLast4 ? `****${tx.cardLast4}` : '—',
      tx.amount,
    ]);
    row.getCell(5).numFmt = '"$"#,##0.00';
    row.getCell(5).alignment = { horizontal: 'right' };
  }

  // Total row
  const total = txs.reduce((s, t) => s + t.amount, 0);
  const totalRow = sheet.addRow(['', '', '', 'TOTAL', total]);
  totalRow.font = { bold: true };
  totalRow.getCell(4).alignment = { horizontal: 'right' };
  totalRow.getCell(5).numFmt = '"$"#,##0.00';
  totalRow.getCell(5).alignment = { horizontal: 'right' };
  totalRow.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  });

  const filename = `estado-cuenta-${(MONTH_NAMES[m] ?? m).toString().toLowerCase()}-${y}.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  await workbook.xlsx.write(res);
  res.end();
});

// PATCH /api/transactions/:id
router.patch('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const tx = await prisma.transaction.findFirst({
    where: { id: req.params.id, ...ownerFilter(req.scope!) },
  });

  if (!tx) {
    res.status(404).json({ error: 'Transacción no encontrada' });
    return;
  }

  const { amount, merchant, cardLast4, category, date, installments, expenseType, paymentMethod } =
    req.body;
  const months = installments ? parseInt(installments) : 1;

  if (paymentMethod && !PAYMENT_METHODS.includes(paymentMethod)) {
    res.status(400).json({ error: `paymentMethod debe ser uno de: ${PAYMENT_METHODS.join(', ')}` });
    return;
  }

  if (expenseType && !(EXPENSE_TYPES as readonly string[]).includes(expenseType)) {
    res.status(400).json({ error: `expenseType debe ser uno de: ${EXPENSE_TYPES.join(', ')}` });
    return;
  }

  // Convertir transacción regular en cuotas
  if (months > 1 && !tx.installmentGroupId) {
    const totalAmount = amount !== undefined ? parseFloat(amount) : tx.amount;
    const monthlyAmount = Math.round((totalAmount / months) * 100) / 100;
    const groupId = randomUUID();
    const startDate = date ? new Date(date) : new Date(tx.date);
    const merchantName = merchant ?? tx.merchant;
    const cat = category ?? tx.category;
    const card = cardLast4 !== undefined ? (cardLast4 || null) : tx.cardLast4;

    await prisma.transaction.delete({ where: { id: req.params.id } });

    const txData = Array.from({ length: months }, (_, i) => {
      const d = new Date(startDate);
      d.setMonth(d.getMonth() + i);
      return {
        userId: req.userId!,
        amount: monthlyAmount,
        merchant: merchantName,
        cardLast4: card,
        category: cat,
        rawText: `Manual: ${merchantName} (${i + 1}/${months})`,
        date: d,
        installments: months,
        installmentNumber: i + 1,
        installmentGroupId: groupId,
        expenseType: expenseType ?? tx.expenseType,
        paymentMethod: paymentMethod ?? tx.paymentMethod,
      };
    });

    await prisma.transaction.createMany({ data: txData });

    writeLog({
      type: 'TRANSACTION',
      level: 'INFO',
      userId: req.userId,
      message: `Transacción convertida a cuotas: ${merchantName} $${totalAmount} (${months} meses)`,
      meta: { installmentGroupId: groupId, merchant: merchantName, totalAmount, months, monthlyAmount },
    }).catch(() => {});

    res.json({ installmentGroupId: groupId, count: months, monthlyAmount, totalAmount });
    return;
  }

  const updated = await prisma.transaction.update({
    where: { id: req.params.id },
    data: {
      ...(amount !== undefined ? { amount: parseFloat(amount) } : {}),
      ...(merchant !== undefined ? { merchant } : {}),
      ...(cardLast4 !== undefined ? { cardLast4: cardLast4 || null } : {}),
      ...(category !== undefined ? { category } : {}),
      ...(date !== undefined ? { date: new Date(date) } : {}),
      ...(expenseType !== undefined ? { expenseType } : {}),
      ...(paymentMethod !== undefined ? { paymentMethod } : {}),
    },
  });

  writeLog({
    type: 'TRANSACTION',
    level: 'INFO',
    userId: req.userId,
    message: `Transacción editada: ${updated.merchant} $${updated.amount}`,
    meta: { transactionId: updated.id },
  }).catch(() => {});

  res.json(updated);
});

// GET /api/transactions/:id
router.get('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const tx = await prisma.transaction.findFirst({
    where: { id: req.params.id, ...ownerFilter(req.scope!) },
  });

  if (!tx) {
    res.status(404).json({ error: 'Transacción no encontrada' });
    return;
  }

  res.json(tx);
});

// DELETE /api/transactions/:id
// Query param: ?all=true → elimina todas las cuotas del mismo grupo
router.delete('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const tx = await prisma.transaction.findFirst({
    where: { id: req.params.id, ...ownerFilter(req.scope!) },
  });

  if (!tx) {
    res.status(404).json({ error: 'Transacción no encontrada' });
    return;
  }

  if (req.query.all === 'true' && tx.installmentGroupId) {
    await prisma.transaction.deleteMany({
      where: { installmentGroupId: tx.installmentGroupId, ...ownerFilter(req.scope!) },
    });
    writeLog({
      type: 'TRANSACTION',
      level: 'WARN',
      userId: req.userId,
      message: `Cuotas eliminadas: ${tx.merchant} (grupo ${tx.installmentGroupId})`,
      meta: { installmentGroupId: tx.installmentGroupId, merchant: tx.merchant },
    }).catch(() => {});
  } else {
    await prisma.transaction.delete({ where: { id: req.params.id } });
    writeLog({
      type: 'TRANSACTION',
      level: 'WARN',
      userId: req.userId,
      message: `Transacción eliminada: ${tx.merchant} $${tx.amount}`,
      meta: { transactionId: tx.id, merchant: tx.merchant, amount: tx.amount },
    }).catch(() => {});
  }

  res.status(204).send();
});

export default router;

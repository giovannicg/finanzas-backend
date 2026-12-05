# Finanzas Backend

Backend para tracking automático de gastos desde SMS bancarios via iPhone Shortcuts.

## Flujo

```
SMS bancario llega al iPhone
        ↓
Shortcuts Automation (sin Apple Developer, sin app)
        ↓
POST /api/webhook/sms  →  Railway Backend
        ↓
Parsea + Categoriza + Guarda en PostgreSQL
        ↓
Sincroniza a Notion (opcional)
```

---

## Setup en producción (Railway)

### 1. Fork / clonar el repo

```bash
git clone https://github.com/giovannicg/finanzas-backend.git
cd finanzas-backend
```

### 2. Crear proyecto en Railway

1. Entra a [railway.app](https://railway.app) y crea una cuenta
2. **New Project → Deploy from GitHub repo** → selecciona `finanzas-backend`
3. En el servicio configurar:
   - **Root Directory**: `backend`
   - **Build Command**: `npm install && npx prisma generate && npm run build`
   - **Start Command**: `npx prisma migrate deploy && node dist/index.js`

### 3. Agregar PostgreSQL

En el mismo proyecto de Railway:
- **New → Database → PostgreSQL**
- Railway conecta `DATABASE_URL` automáticamente al servicio

### 4. Variables de entorno en Railway

En el servicio del backend → **Variables**:

```
JWT_SECRET=         # genera uno con: openssl rand -hex 32
INBOX_DOMAIN=       # cualquier texto, ej: finanzas.app  (no necesitas dominio real)
PORT=               # 3000
NOTION_TOKEN=       # opcional, ver sección Notion
NOTION_DATABASE_ID= # opcional
```

### 5. Obtener tu URL

Railway genera una URL tipo:
```
https://finanzas-backend-production.up.railway.app
```

---

## Crear tu cuenta de usuario

```bash
curl -s -X POST https://TU-URL.up.railway.app/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"tu@email.com","password":"tucontraseña"}' | jq .
```

Guarda el `token` que devuelve — lo necesitas para el Shortcut.

Para renovarlo cuando expire (30 días):
```bash
curl -s -X POST https://TU-URL.up.railway.app/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"tu@email.com","password":"tucontraseña"}' | jq .token
```

---

## Configurar iPhone Shortcut

### Crear el Shortcut

1. Abre **Atajos** → **Automatización** → **+**
2. **Nueva automatización personal**
3. Trigger: **"El mensaje llega"**
   - De: [selecciona el contacto de tu banco]
   - Marca **"Ejecutar inmediatamente"** (sin confirmación)

### Acciones del Shortcut

```
① Acción: "Texto"
   Contenido: [Contenido del mensaje]  ← variable del trigger

② Acción: "Obtener ubicación actual"        ← opcional, para saber dónde gastaste

③ Acción: "Obtener detalles de ubicaciones" → Dirección   (de la ubicación del paso ②)

④ Acción: "Obtener contenido de URL"
   URL: https://finanzas-backend-ten.vercel.app/api/webhook/sms
   Método: POST
   Tipo de solicitud: JSON
   Cuerpo:
     token     →  "fin_...tu_api_token"     (Dashboard → Tokens)
     text      →  [Texto del paso ①]
     lat       →  [Ubicación actual → Latitud]
     lng       →  [Ubicación actual → Longitud]
     location  →  [Dirección del paso ③]
```

`lat`, `lng` y `location` son opcionales. Acepta números con coma o punto decimal.
La primera vez, iOS pide permiso de ubicación para Atajos: elige **"Permitir siempre"**
o la automatización no podrá leerla en segundo plano.

### Para tu novia

Ella repite el mismo proceso con su propia cuenta (registro + su propio Shortcut con su token).

---

## Registrar efectivo desde el iPhone

La automatización anterior se dispara con el SMS del banco, así que **solo captura
pagos con tarjeta**. Para el efectivo hace falta un atajo manual, que lanzas tú en el
momento de pagar.

### Crear el atajo

1. Abre **Atajos** → pestaña **Mis atajos** → **+**
2. Ponle nombre: **Gasto en efectivo**

### Acciones

```
① "Pedir entrada"
   Pregunta:        ¿Cuánto?
   Tipo de entrada: Número

② "Pedir entrada"
   Pregunta:        ¿En qué?
   Tipo de entrada: Texto

③ "Obtener contenido de URL"
   URL:    https://finanzas-backend-ten.vercel.app/api/transactions
   Método: POST
   Cabeceras:
     Authorization  →  Bearer fin_...tu_api_token     (Dashboard → API Tokens)
   Tipo de solicitud: JSON
   Cuerpo:
     amount         →  [Entrada proporcionada del paso ①]
     merchant       →  [Entrada proporcionada del paso ②]
     paymentMethod  →  "CASH"
```

Eso es todo. **`category` no hace falta**: el backend la deduce del concepto con el
mismo categorizador que usa el SMS. Si quieres fijarla a mano, añade `category` al
cuerpo y manda el nombre exacto de una de tus categorías.

### Lanzarlo rápido

Un atajo que tardas en abrir es un atajo que no usas. Elige una de estas:

| Cómo | Dónde se configura |
|---|---|
| **Botón de Acción** (iPhone 15 Pro y posteriores) | Ajustes → Botón de Acción → Atajo |
| **Toque en la parte trasera** | Ajustes → Accesibilidad → Tocar → Tocar atrás |
| **Icono en la pantalla de inicio** | En el atajo: Compartir → Añadir a pantalla de inicio |
| **Pantalla de bloqueo** | Mantén pulsada la pantalla de bloqueo → Personalizar → añade el widget de Atajos |
| **Siri** | Di "Oye Siri, Gasto en efectivo" (usa el nombre del atajo) |

### Campos opcionales

Si quieres más detalle, añade al cuerpo del paso ③:

| Campo | Para qué | Valores |
|---|---|---|
| `expenseType` | Separar un imprevisto del gasto corriente | `FIXED`, `PLANNED`, `VARIABLE` (por defecto), `UNEXPECTED` |
| `category` | Fijar la categoría en vez de deducirla | el nombre exacto de una de tus categorías |
| `date` | Registrar un gasto de otro día | ISO 8601, p. ej. `2026-12-04` |
| `paymentMethod` | Distinguir la forma de pago | `CASH`, `CARD`, `TRANSFER`, `OTHER` |

Con `paymentMethod` relleno, el informe de **Informes → Tarjeta frente a efectivo**
te muestra cuánto de tu gasto ya no pasa por la tarjeta.

### Variante para gastos imprevistos

Duplica el atajo, llámalo **Gasto imprevisto** y añade al cuerpo
`expenseType → "UNEXPECTED"`. Así una avería o una urgencia médica no contamina tu
presupuesto de gasto variable cotidiano, que es lo que de verdad controlas.

---

## Hogar compartido

Dos personas que comparten gastos necesitan una foto conjunta del dinero sin perder
quién pagó cada cosa. Eso es lo que hace un **hogar**.

### La regla

| | Alcance |
|---|---|
| **Lecturas** (plan, fondos, eventos, informes, límites) | Todo el hogar |
| **Escrituras** (crear un gasto, un fondo, un evento) | Personales: la fila guarda tu `userId` |

De ahí sale "quién pagó" sin añadir ninguna columna: cada gasto ya recuerda quién lo
registró. El informe lo muestra en **Informes → Quién pagó**.

Dos cosas quedan **fuera** del hogar a propósito: los **API tokens** y los **logs**.
Compartir el presupuesto no es compartir las llaves de la cuenta.

### Cómo se monta

1. Uno de los dos entra en **Hogar** → **Crear un hogar**
2. **Generar código** → le pasa los 8 caracteres al otro
3. El otro entra en **Hogar** → **Unirme a un hogar** → pega el código

El código evita vocales y los caracteres que se confunden (`0`/`O`, `1`/`I`/`L`), así que
se puede dictar por teléfono. Caduca en 7 días y sirve una sola vez.

En **Hogar → Cómo apareces** cada uno pone su nombre; si se deja vacío se usa la parte
inicial del email.

### Qué NO pasa al unirse

No se mueve ni se fusiona ningún dato. Cada gasto, fondo y evento sigue perteneciendo a
quien lo creó; lo único que cambia es que las lecturas abarcan a los dos. Por eso salir
del hogar es inofensivo: cada uno recupera su vista individual sin perder nada.

Un hogar de **una sola persona** tiene exactamente el mismo alcance que ningún hogar, así
que crear el hogar antes de que la otra persona se una no cambia nada de lo que ves.

---

## Sincronización con Notion (opcional)

### Crear la base de datos en Notion

Crea una página con una base de datos **Table** con estas propiedades:

| Propiedad | Tipo |
|---|---|
| Comercio | Title |
| Monto | Number → Peso mexicano |
| Categoría | Select |
| Tarjeta | Text |
| Fecha | Date |
| SMS | Text |

### Crear Integration

1. Ve a [notion.so/my-integrations](https://www.notion.so/my-integrations)
2. **New Integration** → nombre: "Finanzas" → copia el token
3. En tu base de datos: `···` → **Connections** → agrega tu integration
4. Copia el ID de la base de datos (está en la URL: `notion.so/xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx?v=...`)

### Agregar variables en Railway

```
NOTION_TOKEN=secret_xxxxxxxxxx
NOTION_DATABASE_ID=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

Cada SMS que llegue aparecerá automáticamente en Notion.

---

## Probar manualmente

```bash
# Registrar usuario
curl -s -X POST https://TU-URL/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"test@test.com","password":"123456"}'

# Simular SMS
curl -X POST https://TU-URL/api/webhook/sms \
  -H "Content-Type: application/json" \
  -d '{
    "token": "TU_JWT",
    "text": "Compra aprobada en UBER EATS por $234.50 con tarjeta terminacion 4521 el 17/03/2026"
  }'

# Ver transacciones
curl https://TU-URL/api/transactions \
  -H "Authorization: Bearer TU_JWT"

# Resumen del mes
curl https://TU-URL/api/transactions/summary \
  -H "Authorization: Bearer TU_JWT"
```

---

## API Reference

### Auth
| Método | Ruta | Descripción |
|---|---|---|
| POST | `/api/auth/register` | Crear cuenta |
| POST | `/api/auth/login` | Login → JWT |

### Transacciones
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/transactions` | Listar (filtros: category, expenseType, paymentMethod, from, to, page) |
| GET | `/api/transactions/summary` | Resumen por categoría del mes |
| POST | `/api/transactions` | Crear manualmente (solo `amount` y `merchant` son obligatorios) |
| DELETE | `/api/transactions/:id` | Eliminar |

### Presupuesto y análisis
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/budget/monthly` | Presupuesto del mes: ingresos, asignaciones, disponible |
| GET | `/api/reports` | Informe semanal o mensual (`period=week\|month`) |
| GET | `/api/reports/calendar` | Calendario financiero de 12 meses |
| GET/POST | `/api/incomes` | Ingresos |
| GET/POST | `/api/fixed-expenses` | Gastos fijos mensuales |
| GET/POST | `/api/planned-events` | Gastos previsibles (+ `/reserve`, `/settle`) |
| GET/POST | `/api/funds` | Fondos de ahorro (+ `/movements`) |
| GET | `/api/households/me` | Hogar, miembros e invitaciones |
| POST | `/api/households` | Crear hogar |
| POST | `/api/households/invites` | Generar código de invitación |
| POST | `/api/households/join` | Unirse con un código |
| POST | `/api/households/leave` | Salir del hogar |

### Alertas
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/alerts` | Listar con gasto actual |
| POST | `/api/alerts` | Crear límite por categoría |
| PATCH | `/api/alerts/:id` | Actualizar |
| DELETE | `/api/alerts/:id` | Eliminar |

### Categorías
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/categories` | Listar categorías custom |
| POST | `/api/categories` | Crear categoría |
| DELETE | `/api/categories/:id` | Eliminar |

### Webhooks
| Método | Ruta | Descripción |
|---|---|---|
| POST | `/api/webhook/sms` | Desde iPhone Shortcuts |
| POST | `/api/webhook/email` | Desde SendGrid Inbound Parse |

---

## Stack

- Node.js + Express + TypeScript
- PostgreSQL + Prisma ORM
- JWT + bcrypt
- Expo Push Notifications (alertas de límite)
- Notion API (sync opcional)

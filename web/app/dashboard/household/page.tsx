"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Check, Trash2, LogOut } from "lucide-react";
import { households as api, type HouseholdState } from "@/lib/api";
import { Card, Stat, Field, Input, Button, ErrorNote, Empty } from "@/components/ui";

export default function HouseholdPage() {
  const [data, setData] = useState<HouseholdState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const [newName, setNewName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [displayName, setDisplayName] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const state = await api.me();
      setData(state);
      setDisplayName(state.displayName ?? "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo cargar tu hogar");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  /** Envuelve una acción para no repetir el manejo de error y la recarga. */
  async function run(action: () => Promise<unknown>, onDone?: string) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await action();
      if (onDone) setNotice(onDone);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo completar la acción");
    } finally {
      setBusy(false);
    }
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(code);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      // Sin permiso de portapapeles: el código está visible para copiarlo a mano.
      setError("No pude copiarlo. Selecciónalo y cópialo a mano.");
    }
  }

  const inHousehold = data?.household != null;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-white">Hogar</h1>
        <p className="text-sm text-gray-500">
          Compartir hogar junta el presupuesto, los fondos y los informes de las dos cuentas
        </p>
      </div>

      <ErrorNote message={error} />
      {notice && (
        <p className="rounded-lg bg-emerald-950/50 px-3 py-2 text-sm text-emerald-300 ring-1 ring-emerald-900">
          {notice}
        </p>
      )}

      {loading && !data ? (
        <Empty message="Cargando…" />
      ) : !data ? null : !inHousehold ? (
        <>
          <Card title="Cómo funciona">
            <p className="text-sm leading-relaxed text-gray-400">
              Al compartir hogar, las dos cuentas siguen existiendo por separado y cada gasto
              recuerda quién lo pagó. Lo que cambia es la lectura: el plan mensual, los fondos,
              los eventos previsibles y los informes empiezan a sumar lo de los dos.
            </p>
            <p className="mt-3 text-sm leading-relaxed text-gray-400">
              No se mueve ni se fusiona ningún dato, así que salir del hogar es inofensivo: cada
              uno recupera su vista individual sin perder nada de lo registrado.
            </p>
          </Card>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card title="Crear un hogar">
              <p className="mb-4 text-sm text-gray-400">
                Crea el hogar y luego pásale el código a tu pareja.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  run(() => api.create(newName), "Hogar creado. Ahora genera un código.");
                }}
                className="space-y-4"
              >
                <Field label="Nombre del hogar">
                  <Input
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Casa, Nosotros…"
                    required
                  />
                </Field>
                <Button type="submit" disabled={busy || !newName.trim()}>
                  {busy ? "Creando…" : "Crear hogar"}
                </Button>
              </form>
            </Card>

            <Card title="Unirme a un hogar">
              <p className="mb-4 text-sm text-gray-400">
                Si tu pareja ya creó el hogar, pídele el código y pégalo aquí.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  run(() => api.join(joinCode), "Te has unido al hogar.");
                }}
                className="space-y-4"
              >
                <Field label="Código de invitación" hint="8 caracteres, sin distinguir mayúsculas">
                  <Input
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                    placeholder="B7KM3QPX"
                    className="font-mono tracking-widest"
                    required
                  />
                </Field>
                <Button type="submit" disabled={busy || !joinCode.trim()}>
                  {busy ? "Uniéndome…" : "Unirme"}
                </Button>
              </form>
            </Card>
          </div>
        </>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
            <Stat label="Hogar" value={data.household!.name} />
            <Stat
              label="Miembros"
              value={String(data.members.length)}
              sub={data.members.length === 1 ? "esperando a tu pareja" : undefined}
              tone={data.members.length === 1 ? "warn" : "good"}
            />
            <Stat label="Códigos activos" value={String(data.invites.length)} />
          </div>

          <Card title="Miembros">
            <div className="divide-y divide-gray-800">
              {data.members.map((m) => (
                <div key={m.id} className="flex items-center justify-between gap-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-white">
                      {m.name}
                      {m.isYou && <span className="ml-2 text-xs text-indigo-400">tú</span>}
                    </p>
                    <p className="truncate text-xs text-gray-500">{m.email}</p>
                  </div>
                </div>
              ))}
            </div>
            {data.members.length === 1 && (
              <p className="mt-3 rounded-lg bg-gray-800/60 px-3 py-2 text-xs text-gray-400">
                Hasta que tu pareja se una, todo se ve igual que antes: un hogar de una persona
                tiene exactamente el mismo alcance que ningún hogar.
              </p>
            )}
          </Card>

          <Card title="Cómo apareces en «quién pagó»">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                run(() => api.setDisplayName(displayName.trim() || null), "Nombre actualizado.");
              }}
              className="flex flex-wrap items-end gap-2"
            >
              <Field label="Tu nombre" hint="Si lo dejas vacío se usa la parte inicial de tu email">
                <Input
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Gio"
                />
              </Field>
              <Button type="submit" variant="ghost" disabled={busy}>
                Guardar
              </Button>
            </form>
          </Card>

          <Card
            title="Códigos de invitación"
            action={
              <Button
                variant="ghost"
                onClick={() => run(() => api.invite(), "Código generado.")}
                disabled={busy}
                className="px-3 py-1.5 text-xs"
              >
                Generar código
              </Button>
            }
          >
            {data.invites.length === 0 ? (
              <Empty message="No hay códigos activos. Genera uno para invitar a tu pareja." />
            ) : (
              <div className="divide-y divide-gray-800">
                {data.invites.map((inv) => (
                  <div key={inv.id} className="flex items-center justify-between gap-4 py-3">
                    <div className="min-w-0">
                      <p className="font-mono text-lg tracking-widest text-white">{inv.code}</p>
                      <p className="text-xs text-gray-500">
                        caduca el{" "}
                        {new Date(inv.expiresAt).toLocaleDateString("es", {
                          day: "2-digit",
                          month: "long",
                        })}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        onClick={() => copyCode(inv.code)}
                        aria-label={`Copiar ${inv.code}`}
                        className="cursor-pointer rounded-lg bg-gray-800 p-2 text-gray-400 transition-colors hover:bg-gray-700 hover:text-white"
                      >
                        {copied === inv.code ? (
                          <Check size={15} className="text-emerald-400" />
                        ) : (
                          <Copy size={15} />
                        )}
                      </button>
                      <button
                        onClick={() => run(() => api.revokeInvite(inv.id), "Código revocado.")}
                        aria-label={`Revocar ${inv.code}`}
                        className="cursor-pointer p-2 text-gray-600 transition-colors hover:text-rose-400"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <p className="mt-3 text-xs text-gray-600">
              El código evita vocales y los caracteres que se confunden (0 y O, 1 e I), así que
              puedes dictarlo por teléfono sin equivocarte. Caduca en 7 días y sirve una sola vez.
            </p>
          </Card>

          <Card title="Salir del hogar">
            <p className="mb-4 text-sm text-gray-400">
              Dejarás de ver los datos de los demás miembros y ellos los tuyos. No se borra nada:
              cada gasto, fondo y evento sigue perteneciendo a quien lo creó.
            </p>
            <Button
              variant="danger"
              onClick={() => run(() => api.leave(), "Has salido del hogar.")}
              disabled={busy}
            >
              <LogOut size={14} className="mr-1.5 inline" />
              Salir del hogar
            </Button>
          </Card>
        </>
      )}
    </div>
  );
}

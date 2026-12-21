import { NextResponse } from 'next/server'
import { autorizadoCron } from '@/lib/cron-auth'
import { GET as rescatar } from '@/app/api/rescatar-media/route'

// 📎 Reintento AUTOMÁTICO de archivos entrantes que no se guardaron (21-dic-2026).
//
// ☠️ POR QUÉ EXISTE: el webhook intenta guardar cada foto/audio/documento UNA sola
// vez (en `waitUntil`). Si esa vez falla —un .ai pesado que no alcanza en el
// tiempo de la función, un tropiezo de Meta o del bucket— nadie lo reintentaba:
// `/api/rescatar-media` existía, pero solo corría si alguien lo disparaba a mano.
// Así se perdió "Sabi regalo.ai" (IND, 593995618579, 5-dic): el bucket lo aceptaba,
// Meta lo tenía, y a los 16 días Meta ya lo había borrado sin que nadie lo bajara.
//
// Cada 15 min (vercel.json) reintenta lo de los últimos 3 días que siga sin
// `media_url`, más nuevo primero. Idempotente: lo ya guardado no se toca.
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(req) {
  if (!autorizadoCron(req)) return NextResponse.json({ error: 'no autorizado' }, { status: 401 })
  const u = new URL(req.url)
  u.pathname = '/api/rescatar-media'
  u.search = '?dias=3&limite=15'
  const res = await rescatar(new Request(u.toString()))
  const cuerpo = await res.json().catch(() => ({}))
  if (cuerpo?.fallaron_con_arreglo) console.error('[cron/media] fallaron con arreglo', JSON.stringify(cuerpo.detalle_fallidos))
  return NextResponse.json({ cron: 'media', ...cuerpo }, { status: res.status })
}

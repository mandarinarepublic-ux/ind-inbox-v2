import test from 'node:test'
import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { asegurarMedia, textoAvisoArchivo, ESPERAS_MS } from '../lib/asegurar-media.js'

const sinDormir = async () => {}

test('si el primer intento falla, reintenta y se queda con el que guardó', async () => {
  const respuestas = [{ url: null, motivo: 'descarga_500' }, { url: null, motivo: 'error: timeout' }, { url: 'https://x/ok.ai', motivo: null }]
  let n = 0
  const r = await asegurarMedia({ mediaId: '1', wamid: 'w', archivar: async () => respuestas[n++], dormir: sinDormir })
  assert.deepStrictEqual(r, { url: 'https://x/ok.ai', motivo: null, intentos: 3 })
})

test('un intento que LANZA no corta los reintentos', async () => {
  let n = 0
  const r = await asegurarMedia({ mediaId: '1', wamid: 'w', dormir: sinDormir,
    archivar: async () => { n += 1; if (n === 1) throw new Error('red'); return { url: 'https://x/a.jpg' } } })
  assert.equal(r.url, 'https://x/a.jpg')
  assert.equal(r.intentos, 2)
})

test('agota todos los intentos y devuelve el último motivo', async () => {
  const esperas = []
  const r = await asegurarMedia({ mediaId: '1', wamid: 'w', dormir: async (ms) => esperas.push(ms),
    archivar: async () => ({ url: null, motivo: 'muy_grande_para_el_bucket' }) })
  assert.deepStrictEqual(r, { url: null, motivo: 'muy_grande_para_el_bucket', intentos: ESPERAS_MS.length })
  assert.deepStrictEqual(esperas, ESPERAS_MS.filter(Boolean))
})

test('sin token o sin media_id no reintenta: no tiene arreglo', async () => {
  let n = 0
  const r = await asegurarMedia({ mediaId: '', wamid: 'w', dormir: sinDormir,
    archivar: async () => { n += 1; return { url: null, motivo: 'sin_media_id' } } })
  assert.equal(n, 1)
  assert.equal(r.url, null)
})

test('los reintentos caben en el tiempo máximo del webhook', () => {
  const total = ESPERAS_MS.reduce((a, b) => a + b, 0) / 1000
  const src = readFileSync(new URL('../app/api/webhook/route.js', import.meta.url), 'utf8')
  const max = Number(src.match(/export const maxDuration = (\d+)/)[1])
  // Margen para descargar y subir un archivo pesado en cada intento.
  assert.ok(max - total >= 120, `maxDuration ${max}s deja poco margen para ${total}s de esperas`)
})

test('el webhook guarda el archivo entrante CON reintentos, no con un solo intento', () => {
  const src = readFileSync(new URL('../app/api/webhook/route.js', import.meta.url), 'utf8')
  assert.match(src, /waitUntil\(guardarMediaAlLlegar\(\{ mediaId: m\.mediaId, wamid: m\.wamid \}\)\)/)
  assert.doesNotMatch(src, /waitUntil\(archivarMedia\(/)
})

test('el aviso nombra el archivo y dice qué hacer', () => {
  const t = textoAvisoArchivo({ nombreArchivo: 'Sabi regalo.ai', tipo: 'documento', motivo: 'descarga_500' })
  assert.match(t, /"Sabi regalo\.ai"/)
  assert.match(t, /reenvíe/)
  assert.match(t, /descarga_500/)
  assert.match(textoAvisoArchivo({ tipo: 'audio' }), /un archivo \(audio\)/)
})

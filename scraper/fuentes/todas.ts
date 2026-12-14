import type { EstadoFuente, Fuente, ResultadoFuente } from "../../src/tipos"
import { escribirJson, leerJson, RUTAS } from "../almacen"
import { bajarCinemacenter } from "./cinemacenter"
import { bajarCinemark } from "./cinemark"
import { bajarCinexo } from "./cinexo"
import { bajarLasTipas } from "./lastipas"

type Guardado = ResultadoFuente & { actualizado: string }
export type Bajadores = Record<Fuente, () => Promise<ResultadoFuente>>

const bajadoresReales = (hoy: string): Bajadores => ({
  cinemark: () => bajarCinemark(),
  // Cinexo recibe su resguardo para cubrir, fecha por fecha, las que no respondan.
  cinexo: async () => bajarCinexo(hoy, undefined, await leerJson<Guardado>(RUTAS.fuente("cinexo"), { actualizado: "", funciones: [] })),
  lastipas: () => bajarLasTipas(),
  cinemacenter: () => bajarCinemacenter(),
})

/**
 * Baja las cuatro fuentes. Si una se rompe, usa lo último que se bajó bien de ella,
 * así la página no pierde ese cine; el estado avisa desde cuándo son esos datos.
 * Los avisos de las fuentes que anduvieron a medias vuelven en `avisos` para el log.
 */
export async function bajarTodas(ahora: string, bajadores = bajadoresReales(ahora.slice(0, 10)), rutaDe = RUTAS.fuente) {
  const resultados = {} as Record<Fuente, ResultadoFuente>
  const estados = {} as Record<Fuente, EstadoFuente>
  const avisos: string[] = []
  for (const [fuente, bajar] of Object.entries(bajadores) as [Fuente, () => Promise<ResultadoFuente>][]) {
    try {
      const { avisos: avisosDeLaFuente = [], ...resultado } = await bajar()
      resultados[fuente] = resultado
      estados[fuente] = { ok: true, actualizado: ahora }
      await escribirJson(rutaDe(fuente), { actualizado: ahora, ...resultado } satisfies Guardado)
      console.log(`✓ ${fuente}: ${resultado.funciones.length} funciones`)
      for (const aviso of avisosDeLaFuente) {
        console.warn(`  ! ${fuente}: ${aviso}`)
        avisos.push(`${fuente}: ${aviso}`)
      }
    } catch (error) {
      const anterior = await leerJson<Guardado>(rutaDe(fuente), { actualizado: "", funciones: [] })
      resultados[fuente] = anterior
      estados[fuente] = { ok: false, actualizado: anterior.actualizado, error: (error as Error).message }
      console.error(`✗ ${fuente}: ${(error as Error).message} (uso los datos de ${anterior.actualizado || "ninguna corrida"})`)
    }
  }
  return { resultados, estados, avisos }
}

import { sumarDias } from "../../src/fechas"
import type { Cine, FuncionCruda, ResultadoFuente } from "../../src/tipos"
import { esperar, leerJsonDe, pedir, traerTexto, type Traer } from "../http"

const API = "https://apifront.cinexo.com.ar/mobile/consultas/peliculas/PeliculasConFuncionesYHorarios"
// Las Tipas (complejo 1009) se fue de Cinexo en diciembre de 2026 a lastipascinemas.com.ar: su sitio viejo publica
// "dates":[] y la API devuelve vacío. Pedirlo tiraba la fuente entera, Alta Gracia incluida.
const COMPLEJOS: { cine: Cine; id: string; sitio: string }[] = [{ cine: "altagracia", id: "4000", sitio: "https://www.cinealtagracia.com.ar" }]
const DIAS_DE_BARRIDO = 90
/** Fechas que pueden no responder en una corrida sin dar la fuente por caída; con más, es una caída de verdad. */
export const MAXIMO_FECHAS_FALLIDAS = 2

type PeliculaCinexo = { peliculas_codigo: string; peliculas_nombre: string; peliculas_duracion?: string; imagen?: string }
type FuncionCinexo = { _id: string; codPelicula: string; hora: string; subtitulada: string; formato: string; trasnoche: string; idUltracine: string }
export type DatosCinexo = { datos: PeliculaCinexo[]; funciones: FuncionCinexo[] }
/** `limiteTotal`: milisegundos para todo el barrido; pasado eso la fuente se da por caída y el resto del pipeline sigue. */
export type EntornoCinexo = { traer: Traer; pausa: number; limiteTotal?: number }
export type Resguardo = { actualizado: string; funciones: FuncionCruda[] }
const SIN_RESGUARDO: Resguardo = { actualizado: "", funciones: [] }
const LIMITE_TOTAL = 12 * 60_000
// Una fecha que apifront no tiene en caché tarda de 10 a 60 s (su gateway corta a los 60 s con 504); pedida de nuevo
// sale en 1 s. Con el límite general de 30 s los intentos se agotaban antes de que el servidor terminara y se perdía
// la fuente entera (29/11, 5/12 y 6/12/2026). Esperar más de 65 s no sirve: el gateway ya cortó.
const traerConPaciencia: Traer = async (url, opciones) =>
  url.startsWith(API) ? (await pedir(url, opciones, { intentos: 3, esperaBase: 5000, limite: 65_000 })).text() : traerTexto(url, opciones)
const ENTORNO: EntornoCinexo = { traer: traerConPaciencia, pausa: 600, limiteTotal: LIMITE_TOTAL } // apifront publica ratelimit-policy 120;w=60

/** Timeout, red caída, 5xx o 429: vale la pena cubrirlo. Un 4xx es un pedido que la API rechaza y tiene que cortar. */
export function esTransitorio(error: unknown): boolean {
  const estado = /^HTTP (\d{3}) en /.exec((error as Error)?.message ?? "")?.[1]
  return estado === undefined || Number(estado) >= 500 || estado === "429"
}

/**
 * Baja todas las fechas de cada complejo. Si una fecha no responde por un error transitorio, reusa lo que esa
 * fecha tenía en el resguardo de la corrida anterior, marcado con `reusadaDesde`, y lo deja en `avisos`, en lugar
 * de perder la fuente entera. Cortan todo: más de MAXIMO_FECHAS_FALLIDAS fechas caídas, una fecha cuyo resguardo
 * viene reusado desde antes de ayer, un 4xx, una respuesta rota (no es JSON, success=false, cambió la forma) y un
 * barrido que pasa de `limiteTotal`.
 */
export async function bajarCinexo(hoy: string, entorno: EntornoCinexo = ENTORNO, resguardo = SIN_RESGUARDO): Promise<ResultadoFuente> {
  const limiteTotal = entorno.limiteTotal ?? LIMITE_TOTAL
  const arranque = Date.now()
  const funciones: FuncionCruda[] = []
  const avisos: string[] = []
  let fallidas = 0
  for (const complejo of COMPLEJOS) {
    const delComplejo: FuncionCruda[] = []
    let frescas = 0
    for (const dia of await fechasPublicadas(complejo.sitio, hoy, entorno.traer)) {
      if (Date.now() - arranque > limiteTotal) throw new Error(`Cinexo: el barrido pasó los ${Math.round(limiteTotal / 60_000)} min (iba por ${complejo.cine} ${dia})`)
      const [anio, mes, diaDelMes] = dia.split("-")
      const url = `${API}?idComplejo=${complejo.id}&fecha=${diaDelMes}/${mes}/${anio}`
      let texto: string
      try {
        texto = await entorno.traer(url)
      } catch (error) {
        if (!esTransitorio(error) || ++fallidas > MAXIMO_FECHAS_FALLIDAS) throw error
        const deEsaFecha = resguardo.funciones
          .filter((funcion) => funcion.cine === complejo.cine && funcion.diaDeCine === dia)
          .map((funcion) => ({ ...funcion, reusadaDesde: funcion.reusadaDesde ?? resguardo.actualizado }))
        const desde = deEsaFecha.map((funcion) => funcion.reusadaDesde).sort()[0]
        // Una fecha que no responde hace días ya no es un tropiezo: que avise como caída y no muestre datos viejos.
        if (desde && desde.slice(0, 10) < sumarDias(hoy, -1)) throw new Error(`Cinexo ${complejo.cine} ${dia}: no responde desde ${desde} (${(error as Error).message})`)
        delComplejo.push(...deEsaFecha)
        const origen = desde ? ` de ${desde}` : ""
        avisos.push(`${complejo.cine} ${dia} no respondió (${(error as Error).message}); reuso ${deEsaFecha.length} funciones${origen}`)
        await esperar(entorno.pausa)
        continue
      }
      const respuesta = leerJsonDe(texto, `Cinexo ${complejo.id} ${dia}`)
      if (respuesta?.success !== true) throw new Error(`Cinexo ${complejo.id} ${dia}: ${respuesta?.message ?? "success no es true"}`)
      const nuevas = parsearCinexo(respuesta.data, complejo.cine, complejo.sitio, dia)
      frescas += nuevas.length
      delComplejo.push(...nuevas)
      await esperar(entorno.pausa)
    }
    // Un complejo sin ninguna función recién bajada es una respuesta rota, no un cine vacío (lo reusado no prueba nada).
    if (!frescas) throw new Error(`Cinexo: 0 funciones en ${complejo.cine}`)
    funciones.push(...delComplejo)
  }
  return avisos.length ? { funciones, avisos } : { funciones }
}

/** Fechas con programación, desde ayer (la trasnoche de ayer figura bajo ayer). */
export async function fechasPublicadas(sitio: string, hoy: string, traer: Traer): Promise<string[]> {
  // La lista viaja en el payload RSC de la home; en el HTML común viene escapada y la regex no la ve.
  const payload = await traer(`${sitio}/es-AR`, { headers: { RSC: "1" } })
  const coincidencia = payload.match(/"dates":(\[[^\]]*\])/)
  const fechas: string[] | undefined = coincidencia
    ? leerJsonDe(coincidencia[1], `Cinexo fechas de ${sitio}`).map((fecha: { fecha?: string }) => fecha.fecha)
    : undefined
  if (fechas?.length && fechas.every((fecha) => /^\d{4}-\d\d-\d\d$/.test(fecha ?? ""))) return fechas.filter((fecha) => fecha >= sumarDias(hoy, -1))
  console.warn(`Cinexo: no encontré la lista de fechas en ${sitio}, barro ${DIAS_DE_BARRIDO} días`)
  // shortcut: barrido fijo (un pedido por día); agrandarlo si aparecen preventas más lejanas
  return Array.from({ length: DIAS_DE_BARRIDO }, (_vacio, indice) => sumarDias(hoy, indice))
}

export function parsearCinexo(datos: DatosCinexo, cine: Cine, sitio: string, dia: string): FuncionCruda[] {
  if (!Array.isArray(datos?.datos) || !Array.isArray(datos?.funciones)) throw new Error(`Cinexo ${dia}: cambió la forma de la respuesta`)
  const peliculas = new Map(datos.datos.map((pelicula) => [pelicula.peliculas_codigo, pelicula]))
  return datos.funciones.map((funcion) => {
    const pelicula = peliculas.get(funcion.codPelicula)
    if (!pelicula?.peliculas_nombre) throw new Error(`Cinexo: la función ${funcion._id} no tiene película`)
    if (funcion.subtitulada !== "0" && funcion.subtitulada !== "1") throw new Error(`Cinexo: subtitulada="${funcion.subtitulada}" en ${funcion._id}`)
    if (!/^\d\d:\d\d$/.test(funcion.hora ?? "")) throw new Error(`Cinexo: hora rara "${funcion.hora}" en ${funcion._id}`)
    // El sitio lista la trasnoche bajo el día anterior y le suma un día si la hora es menor a 06:00.
    const trasnoche = funcion.hora < "06:00"
    if (trasnoche !== (funcion.trasnoche === "1")) throw new Error(`Cinexo: trasnoche inconsistente en la función ${funcion._id}`)
    return {
      fuente: "cinexo",
      cine,
      titulo: pelicula.peliculas_nombre.trim(),
      diaDeCine: dia,
      inicio: `${trasnoche ? sumarDias(dia, 1) : dia}T${funcion.hora}`,
      formato: funcion.formato,
      version: funcion.subtitulada === "1" ? "SUB" : "CAST",
      compra: `${sitio}/es-AR/compra?cid=${funcion.idUltracine}&fid=${funcion._id}&pid=${funcion.codPelicula}`,
      poster: pelicula.imagen || undefined,
      duracion: Number(pelicula.peliculas_duracion) || undefined,
    }
  })
}

/** La página de compra (solo lectura, no reserva) trae las tarifas; sin tarifas la función no se puede comprar. */
export async function tieneVenta(compra: string, entorno = ENTORNO): Promise<boolean> {
  const payload = await entorno.traer(compra, { headers: { RSC: "1" } })
  await esperar(entorno.pausa)
  const posicion = payload.indexOf('"tarifas":')
  // Si cambia el payload no hay evidencia de que falte la venta: no la marco sospechosa.
  if (posicion === -1) return true
  return !payload.startsWith('"tarifas":[]', posicion)
}

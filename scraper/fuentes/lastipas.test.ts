import { describe, expect, test } from "bun:test"
import { leerFixture, leerFixtureJson, traerFalso } from "../fixtures/ayudas"
import { bajarLasTipas, parsearLasTipas, PLATAFORMA_CONOCIDA, plataforma, type HorarioLasTipas, type PeliculaLasTipas } from "./lastipas"

// Respuestas reales del 14/12/2026, recortadas: Avengers (trasnoche, 3D con butacas 4D), Duna: Parte Tres, el
// reestreno de Duna: Parte Dos y Shaun el cordero, que no se da en Córdoba.
const CORDOBA = 8
const horarios = async (id: number): Promise<HorarioLasTipas[]> => (await leerFixtureJson(`lastipas_cordoba_${id}.json`)).data
const pelicula = async (id: number): Promise<PeliculaLasTipas> =>
  (await leerFixtureJson("lastipas_peliculas.json")).data.find((item: PeliculaLasTipas) => item.movie.id === id)

/** Contesta como el sitio y la API reales, con los fixtures. `cambios` pisa la respuesta de una ruta. */
const sitioFalso = (cambios: Record<string, string> = {}) =>
  traerFalso(async (url) => {
    for (const [ruta, respuesta] of Object.entries(cambios)) if (url.endsWith(ruta)) return respuesta
    if (url === "https://lastipascinemas.com.ar/") return leerFixture("lastipas_home.html")
    if (url.endsWith("/assets/index-DGy-B2Md.js")) return leerFixture("lastipas_bundle_recorte.js")
    if (url.endsWith("/cinema-branches/get-all-cinemas")) return leerFixture("lastipas_cines.json")
    if (url.endsWith("/showtimes/get-showtimes")) return leerFixture("lastipas_peliculas.json")
    const id = url.match(/\/showtimes\/get-showtimes\/(\d+)\/8$/)?.[1]
    if (id) return leerFixture(`lastipas_cordoba_${id}.json`)
    throw new Error(`HTTP 404 en ${url}`)
  })

describe("parsearLasTipas", () => {
  test("la trasnoche del 15/12 empieza el 16 a las 00:00, y las butacas 4D van como en Cinemark", async () => {
    const funciones = parsearLasTipas(await horarios(19), await pelicula(19), CORDOBA)
    expect(funciones.map((funcion) => [funcion.diaDeCine, funcion.inicio, funcion.version, funcion.formato])).toEqual([
      ["2026-12-15", "2026-12-16T00:00", "SUB", "3D · 4D"],
      ["2026-12-16", "2026-12-16T14:30", "CAST", "3D · 4D"],
      ["2026-12-17", "2026-12-17T18:00", "SUB", "3D · 4D"],
    ])
    expect(funciones[0]).toMatchObject({
      fuente: "lastipas",
      cine: "lastipas",
      titulo: "Avengers: Doomsday",
      sala: "Sala 1",
      compra: "https://lastipascinemas.com.ar/movie/avengers-doomsday",
      duracion: 165,
    })
    expect(funciones[0].poster).toMatch(/^https:\/\/.+\/md\.webp$/)
  })

  test("sin butacas 4D el formato es solo la base", async () => {
    const funciones = parsearLasTipas(await horarios(26), await pelicula(26), CORDOBA)
    expect(funciones.map((funcion) => `${funcion.inicio} ${funcion.version} ${funcion.formato}`)).toEqual([
      "2026-12-15T22:00 SUB 2D · 4D",
      "2026-12-15T18:30 SUB 2D · 4D",
      "2026-12-15T15:00 CAST 2D · 4D",
      "2026-12-16T22:00 SUB 2D",
      "2026-12-16T18:30 SUB 2D",
      "2026-12-16T15:00 CAST 2D",
    ])
  })

  test("el título queda como lo publica el cine; el (RE) lo interpreta limpiarTitulo", async () => {
    const [funcion] = parsearLasTipas(await horarios(33), await pelicula(33), CORDOBA)
    expect(funcion.titulo).toBe("Duna: Parte dos (RE)")
    expect(funcion.sala).toBe("Sala 2 XL")
  })

  test("una función de las 23:00 con marca de trasnoche es del mismo día", async () => {
    // Horario 2734 del 16/12/2026: el cine marca is_late_night en las de las 23:00 aunque no pasen la medianoche.
    const [comun] = await horarios(26)
    const tardia = { ...comun, show_date: "2026-12-17", showtime_display_date: "2026-12-17", start_time: "23:00:00", is_late_night: true }
    const [funcion] = parsearLasTipas([tardia], await pelicula(26), CORDOBA)
    expect([funcion.diaDeCine, funcion.inicio]).toEqual(["2026-12-17", "2026-12-17T23:00"])
  })

  test("una función dada de baja no sale", async () => {
    const [primera, ...resto] = await horarios(26)
    expect(parsearLasTipas([{ ...primera, is_active: false }, ...resto], await pelicula(26), CORDOBA)).toHaveLength(5)
  })

  test("falla con horarios que no cierran", async () => {
    const [comun] = await horarios(26)
    const [trasnoche] = await horarios(19)
    const parsear = async (horario: HorarioLasTipas) => parsearLasTipas([horario], await pelicula(26), CORDOBA)
    // Si corrigen la zona horaria, una función de las 22 pasa a las 01 del día siguiente sin marca de trasnoche.
    await expect(parsear({ ...comun, show_date: "2026-12-16", start_time: "01:00:00" })).rejects.toThrow("no cuadra")
    await expect(parsear({ ...trasnoche, start_time: "09:00:00" })).rejects.toThrow("no cuadra")
    await expect(parsear({ ...trasnoche, show_date: trasnoche.showtime_display_date })).rejects.toThrow("no cuadra")
    await expect(parsear({ ...comun, language: { short_name: "VOSE" } })).rejects.toThrow('idioma nuevo "VOSE"')
    await expect(parsear({ ...comun, start_time: "7:30" })).rejects.toThrow('hora rara "7:30"')
    await expect(parsear({ ...comun, show_date: "15/12/2026" })).rejects.toThrow("cambió la forma")
    await expect(parsear({ ...comun, cinemaRoom: { ...comun.cinemaRoom, cinemaBranch: { id: 2 } } })).rejects.toThrow("otro complejo")
    await expect(parsear({ ...comun, functionModes: [...comun.functionModes, ...trasnoche.functionModes] })).rejects.toThrow("formatos base")
    await expect(parsear({ ...comun, functionModes: [] })).rejects.toThrow("formatos base")
  })
})

describe("plataforma", () => {
  test("lee X-Client-platform del bundle que carga la home", async () => {
    const bundle = (await leerFixture("lastipas_bundle_recorte.js")).replace(PLATAFORMA_CONOCIDA, "web_nueva")
    const { traer, pedidos } = sitioFalso({ "/assets/index-DGy-B2Md.js": bundle })
    expect(await plataforma(traer)).toBe("web_nueva")
    expect(pedidos.map((pedido) => pedido.url)).toEqual(["https://lastipascinemas.com.ar/", "https://lastipascinemas.com.ar/assets/index-DGy-B2Md.js"])
  })

  test("si el sitio cambia o no responde, usa el último valor conocido", async () => {
    expect(await plataforma(sitioFalso({ "lastipascinemas.com.ar/": "<html></html>" }).traer)).toBe(PLATAFORMA_CONOCIDA)
    expect(await plataforma(sitioFalso({ "/assets/index-DGy-B2Md.js": "otra cosa" }).traer)).toBe(PLATAFORMA_CONOCIDA)
    const caido = async () => {
      throw new Error("The operation timed out.")
    }
    expect(await plataforma(caido)).toBe(PLATAFORMA_CONOCIDA)
  })
})

describe("bajarLasTipas", () => {
  const ENTORNO_RAPIDO = { pausa: 0 }

  test("busca el complejo de Córdoba y pide los horarios de cada película con el encabezado del sitio", async () => {
    const { traer, pedidos } = sitioFalso()
    const { funciones } = await bajarLasTipas({ ...ENTORNO_RAPIDO, traer })
    expect(funciones).toHaveLength(10) // 3 de Avengers, 6 de Duna 3, 1 de Duna 2 y ninguna de Shaun
    expect(new Set(funciones.map((funcion) => funcion.cine))).toEqual(new Set(["lastipas"]))
    const deLaApi = pedidos.filter((pedido) => pedido.url.startsWith("https://api.lastipascinemas.com.ar/"))
    expect(deLaApi.map((pedido) => pedido.url.replace("https://api.lastipascinemas.com.ar/api/v1", ""))).toEqual([
      "/cinema-branches/get-all-cinemas",
      "/showtimes/get-showtimes",
      "/showtimes/get-showtimes/19/8",
      "/showtimes/get-showtimes/26/8",
      "/showtimes/get-showtimes/28/8",
      "/showtimes/get-showtimes/33/8",
    ])
    expect(deLaApi.every((pedido) => (pedido.opciones?.headers as Record<string, string>)["X-Client-platform"] === PLATAFORMA_CONOCIDA)).toBe(true)
  })

  test("sin el complejo de Córdoba en la lista no adivina otro", async () => {
    const cines = (await leerFixtureJson("lastipas_cines.json")).filter((cine: { id: number }) => cine.id !== CORDOBA)
    const { traer } = sitioFalso({ "/cinema-branches/get-all-cinemas": JSON.stringify(cines) })
    await expect(bajarLasTipas({ ...ENTORNO_RAPIDO, traer })).rejects.toThrow('no encontré el complejo "CINE LAS TIPAS CORDOBA"')
  })

  test("cero funciones en Córdoba es una respuesta rota", async () => {
    const vacio = '{"status":true,"data":[]}'
    const { traer } = sitioFalso({ "/19/8": vacio, "/26/8": vacio, "/33/8": vacio })
    await expect(bajarLasTipas({ ...ENTORNO_RAPIDO, traer })).rejects.toThrow("0 funciones en Córdoba")
  })

  test("un error de la API corta con su mensaje", async () => {
    const { traer } = sitioFalso({ "/showtimes/get-showtimes": `{"message":"El encabezado 'x-client-platform' es obligatorio."}` })
    await expect(bajarLasTipas({ ...ENTORNO_RAPIDO, traer })).rejects.toThrow("x-client-platform")
    const conHtml = sitioFalso({ "/26/8": "<html>error</html>" }).traer
    await expect(bajarLasTipas({ ...ENTORNO_RAPIDO, traer: conHtml })).rejects.toThrow("no es JSON")
  })
})

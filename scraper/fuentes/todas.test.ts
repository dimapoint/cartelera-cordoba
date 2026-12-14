import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Fuente } from "../../src/tipos"
import { crudaDePrueba } from "../fixtures/ayudas"
import { bajarTodas, type Bajadores } from "./todas"

let carpeta = ""
const rutaDe = (fuente: Fuente) => join(carpeta, `${fuente}.json`)
beforeEach(async () => {
  carpeta = await mkdtemp(join(tmpdir(), "cartelera-"))
})
afterEach(() => rm(carpeta, { recursive: true, force: true }))

const funciona = (titulo: string) => async () => ({ funciones: [crudaDePrueba({ titulo })] })
const seRompe = (mensaje: string) => async () => {
  throw new Error(mensaje)
}

describe("bajarTodas", () => {
  test("guarda lo que se bajó bien de cada fuente", async () => {
    const bajadores: Bajadores = { cinemark: funciona("A"), cinexo: funciona("B"), lastipas: funciona("D"), cinemacenter: funciona("C") }
    const { estados } = await bajarTodas("2026-11-18T15:00", bajadores, rutaDe)
    expect(Object.values(estados).every((estado) => estado.ok)).toBe(true)
    expect((await Bun.file(rutaDe("cinexo")).json()).actualizado).toBe("2026-11-18T15:00")
  })

  test("una fuente rota usa lo último que anduvo y avisa desde cuándo", async () => {
    await bajarTodas("2026-11-18T12:00", { cinemark: funciona("A"), cinexo: funciona("VIEJA"), lastipas: funciona("D"), cinemacenter: funciona("C") }, rutaDe)
    const { resultados, estados } = await bajarTodas(
      "2026-11-18T15:00",
      { cinemark: funciona("A2"), cinexo: seRompe("timeout"), lastipas: funciona("D2"), cinemacenter: funciona("C2") },
      rutaDe,
    )
    expect(estados.cinexo).toEqual({ ok: false, actualizado: "2026-11-18T12:00", error: "timeout" })
    expect(resultados.cinexo.funciones[0].titulo).toBe("VIEJA")
    expect(resultados.cinemacenter.funciones[0].titulo).toBe("C2") // la rotura no frena a las que vienen después
    expect((await Bun.file(rutaDe("cinexo")).json()).actualizado).toBe("2026-11-18T12:00") // no pisa el resguardo
  })

  test("los avisos de una fuente a medias van al log y no al resguardo", async () => {
    const aMedias = async () => ({ funciones: [crudaDePrueba()], avisos: ["altagracia 2026-12-17 no respondió"] })
    const { estados, resultados, avisos } = await bajarTodas("2026-11-18T15:00", { cinemark: funciona("A"), cinexo: aMedias, lastipas: funciona("D"), cinemacenter: funciona("C") }, rutaDe)
    expect(estados.cinexo.ok).toBe(true)
    expect(avisos).toEqual(["cinexo: altagracia 2026-12-17 no respondió"])
    expect(resultados.cinexo).not.toHaveProperty("avisos")
    expect(await Bun.file(rutaDe("cinexo")).json()).not.toHaveProperty("avisos")
  })

  test("una fuente rota sin corridas anteriores queda vacía, sin romper el resto", async () => {
    const { resultados, estados } = await bajarTodas("2026-11-18T15:00", { cinemark: seRompe("HTTP 500"), cinexo: funciona("B"), lastipas: funciona("D"), cinemacenter: funciona("C") }, rutaDe)
    expect(estados.cinemark).toEqual({ ok: false, actualizado: "", error: "HTTP 500" })
    expect(resultados.cinemark.funciones).toEqual([])
    expect(estados.cinexo.ok).toBe(true)
  })
})

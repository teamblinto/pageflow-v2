import { humanize } from '@pageflow/shared'

const HUES: [number, string][] = [[15, 'red'], [40, 'orange'], [65, 'yellow'], [170, 'green'], [195, 'teal'], [255, 'blue'], [290, 'purple'], [340, 'pink'], [361, 'red']]

/** A spoken name for a swatch, such as "Dark green". Falls back to the value itself. */
export function colourName(value: string): string {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim())?.[1]
  if (!hex) return value
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const light = (max + min) / 2
  const range = max - min
  const saturation = range === 0 ? 0 : range / (1 - Math.abs(2 * light - 1))
  if (light < 0.08) return 'Black'
  if (light > 0.95) return 'White'
  const hue = range === 0 ? 0 : (60 * (max === r ? (g - b) / range : max === g ? (b - r) / range + 2 : (r - g) / range + 4) + 360) % 360
  const base = saturation < 0.12 ? 'grey' : (hue < 50 && hue > 5 && light < 0.42 ? 'brown' : HUES.find(([end]) => hue < end)?.[1] ?? 'red')
  const name = light < 0.36 ? `dark ${base}` : light > 0.72 ? `light ${base}` : saturation > 0.12 && saturation < 0.3 ? `muted ${base}` : base
  return name.charAt(0).toUpperCase() + name.slice(1)
}

/** Distinct names for a set of swatches: "Dark blue", "Dark blue 2". */
export function colourNames(values: string[]): string[] {
  const seen = new Map<string, number>()
  return values.map((value) => {
    const name = colourName(value)
    const count = (seen.get(name) ?? 0) + 1
    seen.set(name, count)
    return count > 1 ? `${name} ${count}` : name
  })
}

const SIZES: Record<number, string[]> = { 2: ['Small', 'Large'], 3: ['Small', 'Medium', 'Large'], 4: ['Small', 'Medium', 'Large', 'Extra large'] }

/** Plain words for style options: lengths become sizes, fonts lose their fallbacks. */
export function optionNames(values: string[]): string[] {
  const lengths = values.map((v) => /^(\d*\.?\d+)(px|rem|em)?$/.exec(v.trim()))
  if (lengths.every((m) => m !== null)) {
    const sorted = [...new Set(lengths.map((m) => Number(m[1])))].sort((a, b) => a - b)
    const sized = sorted.filter((n) => n > 0)
    const words = sized.length === sorted.length ? SIZES[sorted.length] : sized.length === 1 ? ['On'] : SIZES[sized.length]
    if (words) return lengths.map((m) => (Number(m[1]) === 0 ? 'None' : (words[sized.indexOf(Number(m[1]))] ?? m[0])))
  }
  return values.map((v) => humanize((v.split(',')[0] ?? v).replace(/['"]/g, '')))
}

/** Messages of the CLIs are read field by field. Nothing about their shape is taken for granted. */
export type Json = Record<string, unknown>
export const json = (v: unknown): Json => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {})
export const text = (v: unknown): string => (typeof v === 'string' ? v : '')
export const number = (v: unknown): number => (typeof v === 'number' ? v : 0)
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

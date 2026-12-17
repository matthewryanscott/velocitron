import {evaluationError} from './errors.js'
import {UnsignedInt} from './functions.js'

// Keep the original keys for comprehensions. UnsignedInt objects need a
// value index because JavaScript Map compares objects by identity.
const unsignedKeys = new WeakMap()

export function typedMap(entries) {
  const map = new Map()
  let unsigned
  for (let [key, value] of entries) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    if (key instanceof UnsignedInt) {
      unsigned ??= new Map()
      const bits = key.valueOf()
      if (unsigned.has(bits)) key = unsigned.get(bits)
      else unsigned.set(bits, key)
    } else if (typeof key !== 'string' && typeof key !== 'boolean' &&
               typeof key !== 'bigint' && typeof key !== 'number') {
      throw evaluationError('invalid_map_key', 'Invalid map key type')
    }
    map.set(key, value)
  }
  if (unsigned) unsignedKeys.set(map, unsigned)
  return map
}

export function mapValue(map, key) {
  if (!(map instanceof Map)) {
    return typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : undefined
  }
  if (Number.isNaN(key)) return
  const exact = map.get(key)
  if (exact !== undefined) return exact
  if (key instanceof UnsignedInt) {
    key = key.valueOf()
    if (map.has(key)) return map.get(key)
  }
  if (typeof key !== 'bigint' && !Number.isInteger(key)) return
  const bits = typeof key === 'bigint' ? key : BigInt(key)
  if (bits !== key && map.has(bits)) return map.get(bits)
  const unsigned = unsignedKeys.get(map)?.get(bits)
  if (unsigned) return map.get(unsigned)
  if (typeof key === 'bigint') return map.get(Number(key))
  if (Number.isSafeInteger(key)) return

  // Different integer keys can round to the same double.
  for (const [stored, candidate] of map) {
    if ((typeof stored === 'bigint' || stored instanceof UnsignedInt) && Number(stored) === key) return candidate
  }
}

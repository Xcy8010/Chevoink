import { runtimeJsonHash } from './runtime-common.js'

// These keywords contain schemas. Other object-valued keywords (notably
// const, enum and default) contain data, even when a key is "description".
const maps = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'])
const children = new Set(['items', 'additionalItems', 'additionalProperties', 'contains', 'propertyNames',
  'unevaluatedProperties', 'unevaluatedItems', 'not', 'if', 'then', 'else', 'allOf', 'anyOf', 'oneOf', 'prefixItems'])

function withoutDescriptions(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema
  if (Array.isArray(schema)) return schema.map(withoutDescriptions)
  return Object.fromEntries(Object.entries(schema).filter(([key, value]) =>
    key !== 'description' || typeof value !== 'string').map(([key, value]) => {
    if (maps.has(key) && value && typeof value === 'object' && !Array.isArray(value))
      return [key, Object.fromEntries(Object.entries(value).map(([name, child]) => [name, withoutDescriptions(child)]))]
    return [key, children.has(key) ? withoutDescriptions(value) : value]
  }))
}

/** Adapter compatibility only. Never use for request, grant, device, operation or receipt identity. */
export function sameToolParameterContract(current: Record<string, unknown>, frozen: Record<string, unknown>) {
  return runtimeJsonHash(current) === runtimeJsonHash(frozen)
    || runtimeJsonHash(withoutDescriptions(current)) === runtimeJsonHash(withoutDescriptions(frozen))
}

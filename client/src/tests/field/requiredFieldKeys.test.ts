import { describe, expect, it } from 'vitest'
import { getRequiredFieldKeys } from '@/utils/httpErrors'

describe('getRequiredFieldKeys', () => {
  it.each([
    ['Path `assignedTo` is required.', ['assignedTo']],
    ['Quote validation failed: assignedTo: Path `assignedTo` is required.', ['assignedTo']],
    ['Quote validation failed: a: Path `a` is required., b: Path `b` is required.', ['a', 'b']],
    ['assignedTo is required', ['assignedTo']],
  ])('extracts keys from %s', (message, keys) => {
    expect(getRequiredFieldKeys(message)).toEqual(keys)
  })

  it.each([
    'Request failed (500)',
    'Quote validation failed: a: Path `a` is required., b: `x` is not a valid enum value for path `b`.',
    'Closing date is required for won deals',
    '',
  ])('leaves other messages alone: %s', (message) => {
    expect(getRequiredFieldKeys(message)).toEqual([])
  })
})

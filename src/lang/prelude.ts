/**
 * The part of the standard library that calls back into user code. It is written in the language
 * itself, so a callback is an ordinary call: it can be stepped into, and an endless loop inside it
 * is stopped like any other.
 */
export const PRELUDE = `
let pi = 3.141592653589793

fn map(items, f) {
  let result = []
  for item in items { push(result, f(item)) }
  return result
}

fn filter(items, keep) {
  let result = []
  for item in items {
    if keep(item) { push(result, item) }
  }
  return result
}

fn reduce(items, start, combine) {
  let total = start
  for item in items { total = combine(total, item) }
  return total
}

fn any(items, test) {
  for item in items {
    if test(item) { return true }
  }
  return false
}

fn all(items, test) {
  for item in items {
    if not test(item) { return false }
  }
  return true
}

fn sum(items) {
  let total = 0
  for item in items { total += item }
  return total
}

// A merge sort: stable, and it calls key() once per item.
fn sort_by(items, key) {
  let from = []
  for item in items { push(from, [key(item), item]) }
  let size = len(from)
  let width = 1
  while width < size {
    let to = []
    let start = 0
    while start < size {
      let middle = min(start + width, size)
      let end = min(start + 2 * width, size)
      let left = start
      let right = middle
      while left < middle or right < end {
        if right >= end or (left < middle and from[left][0] <= from[right][0]) {
          push(to, from[left])
          left += 1
        } else {
          push(to, from[right])
          right += 1
        }
      }
      start = end
    }
    from = to
    width *= 2
  }
  return map(from, fn(pair) => pair[1])
}
`;

# Built-in functions

Parameters with a `?` may be left out, and `...` stands for any number of them. The comment under each
example is what it prints or what its value is.

<!-- Written by `npm run docs` from src/lang/docs.ts. -->

## Output, input and errors

### `print(values...)`

Prints the values with a space between them.

```
print("x is", 5)
// x is 5
```

### `input(prompt?)`

Shows the prompt and waits for a line of text. Gives nil when there is no more input.

```
input("Your name: ")
// "An"
```

### `fail(value)`

Stops with an error, unless a try block catches it.

```
try { fail("too big") } catch e { print(e.message) }
// too big

try { fail({code: 7}) } catch e { print(e.value.code) }
// 7
```

### `assert(test, message?)`

Fails if the test is false. For things that must be true.

```
assert(1 < 2, "math is broken")
```

## Any value

### `type(value)`

The type as text: number, string, bool, nil, array, map or function.

```
type([1, 2])
// "array"
```

### `str(value)`

The text that print would show.

```
str(1.5) + "!"
// "1.5!"
```

### `num(text)`

The number that is written in the text, or nil if it is not a number.

```
num("42")
// 42

num("many")
// nil
```

### `equal(a, b)`

Compares arrays and maps by what is in them. == asks whether they are the same object.

```
equal([1, [2]], [1, [2]])
// true

[1] == [1]
// false
```

### `copy(items)`

A new array or map with the same items.

```
let a = [1]; let b = copy(a); push(b, 2); print(a, b)
// [1] [1, 2]
```

## Arrays, maps and strings

### `len(items)`

The number of items, keys or characters.

```
len("ốc")
// 2
```

### `has(items, wanted)`

Whether a map has the key, an array has the value, or a string has the text.

```
has({a: 1}, "a")
// true

has([4, 5], 6)
// false
```

### `get(items, key, default?)`

The item at a key or index. If there is none: the default, or nil.

```
get({a: 1}, "b", 0)
// 0
```

### `find(items, wanted)`

The first index of a value in an array, or of a text in a string. Nil if there is none.

```
find(["a", "b"], "b")
// 1

find("snail", "nail")
// 1
```

### `slice(items, from, to?)`

The part from one index up to, not including, another. Negative numbers count from the end.

```
slice([1, 2, 3, 4], 1, 3)
// [2, 3]

slice("snail", -4)
// "nail"
```

### `repeat(items, count)`

A string or an array, several times in a row.

```
repeat("ab", 3)
// "ababab"
```

### `remove(items, key)`

Takes out the item at a key or index, and returns it.

```
let a = ["x", "y"]; print(remove(a, 0), a)
// x ["y"]
```

## Arrays

### `push(array, value)`

Adds a value at the end.

```
let a = [1]; push(a, 2); a
// [1, 2]
```

### `pop(array)`

Takes out the last value, and returns it.

```
pop([1, 2, 3])
// 3
```

### `insert(array, index, value)`

Puts a value in front of the one at the index.

```
let a = [1, 3]; insert(a, 1, 2); a
// [1, 2, 3]
```

### `range(from?, to, step?)`

The whole numbers from one up to, not including, another. Starts at 0 if only one is given.

```
range(4)
// [0, 1, 2, 3]

range(10, 0, -3)
// [10, 7, 4, 1]
```

### `sort(array)`

A sorted copy of an array of numbers or of strings.

```
sort([3, 1, 2])
// [1, 2, 3]
```

### `sort_by(items, key)`

A copy sorted by what the function gives for each item. Equal ones keep their order.

```
sort_by(["ccc", "a", "bb"], len)
// ["a", "bb", "ccc"]
```

### `reverse(array)`

A copy in the opposite order.

```
reverse([1, 2, 3])
// [3, 2, 1]
```

### `join(array, separator?)`

One string made of all items.

```
join([1, 2, 3], "-")
// "1-2-3"
```

### `map(items, change)`

A new array with what the function gives for each item.

```
map([1, 2, 3], fn(x) => x * 10)
// [10, 20, 30]
```

### `filter(items, test)`

A new array with the items that pass the test.

```
filter(range(6), fn(x) => x % 2 == 0)
// [0, 2, 4]
```

### `reduce(items, start, combine)`

Combines all items into one value, from the first to the last.

```
reduce([1, 2, 3], 10, fn(total, x) => total + x)
// 16
```

### `sum(items)`

All numbers added up.

```
sum([1, 2, 3])
// 6
```

### `any(items, test)`

Whether at least one item passes the test.

```
any([1, 5], fn(x) => x > 4)
// true
```

### `all(items, test)`

Whether every item passes the test.

```
all([1, 5], fn(x) => x > 4)
// false
```

## Maps

### `keys(map)`

All keys, in the order in which they were added.

```
keys({b: 1, a: 2})
// ["b", "a"]
```

### `values(map)`

All values, in the same order as the keys.

```
values({b: 1, a: 2})
// [1, 2]
```

## Strings

### `upper(text)`

The text in capital letters.

```
upper("ốc")
// "ỐC"
```

### `lower(text)`

The text in small letters.

```
lower("ỐC")
// "ốc"
```

### `trim(text)`

The text without spaces at both ends.

```
trim("  hi ")
// "hi"
```

### `split(text, separator)`

The pieces between the separators. With "" as separator: every character.

```
split("a,b,c", ",")
// ["a", "b", "c"]
```

### `replace(text, from, to)`

The text with every "from" replaced by "to".

```
replace("banana", "a", "o")
// "bonono"
```

### `starts_with(text, start)`

Whether the text starts this way.

```
starts_with("snail", "sn")
// true
```

### `ends_with(text, end)`

Whether the text ends this way.

```
ends_with("main.oc", ".oc")
// true
```

### `pad_left(text, width, fill?)`

Fills up the left side until the text has the width. For columns of numbers.

```
pad_left("7", 3, "0")
// "007"
```

### `pad_right(text, width, fill?)`

Fills up the right side until the text has the width.

```
pad_right("tea", 6, ".")
// "tea..."
```

### `code(text)`

The Unicode number of the first character.

```
code("a")
// 97
```

### `char(code)`

The character with this Unicode number.

```
char(97 + 1)
// "b"
```

## Numbers, chance and time

### `floor(number)`

Rounds down.

```
floor(2.7)
// 2
```

### `ceil(number)`

Rounds up.

```
ceil(2.1)
// 3
```

### `round(number, digits?)`

Rounds to the nearest whole number, or to some digits after the dot.

```
round(2.5)
// 3

round(10 / 3, 2)
// 3.33
```

### `abs(number)`

The number without its sign.

```
abs(-3)
// 3
```

### `min(numbers...)`

The smallest number. Also takes a single array.

```
min(4, 2, 9)
// 2
```

### `max(numbers...)`

The largest number. Also takes a single array.

```
max([4, 2, 9])
// 9
```

### `pow(base, exponent)`

The base to the power of the exponent.

```
pow(2, 10)
// 1024
```

### `sqrt(number)`

The square root.

```
sqrt(9)
// 3
```

### `log(number, base?)`

The logarithm. Without a base, the natural one.

```
log(1000, 10)
// 3
```

### `sin(angle)`

The sine of an angle in radians.

```
round(sin(pi / 2), 9)
// 1
```

### `cos(angle)`

The cosine of an angle in radians.

```
round(cos(pi), 9)
// -1
```

### `pi`

A number, not a function: 3.141592653589793.

```
round(2 * pi, 2)
// 6.28
```

### `random(limit?)`

A random number from 0 up to 1. With a limit: a whole number from 0 up to, not including, it.

```
has(range(6), random(6))
// true
```

### `clock()`

Seconds since some fixed moment. Two readings give a duration.

```
let start = clock(); clock() - start >= 0
// true
```

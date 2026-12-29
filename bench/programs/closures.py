def adder(n):
    total = 0

    def add(x):
        nonlocal total
        total += x + n
        return total

    return add


def main():
    result = 0
    for round in range(200):
        add = adder(round)
        for x in range(1000):
            result = add(x)
    print(result)


main()

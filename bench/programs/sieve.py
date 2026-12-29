def sieve(limit):
    composite = []
    for i in range(limit):
        composite.append(False)
    count = 0
    for i in range(2, limit):
        if composite[i]:
            continue
        count += 1
        j = i * i
        while j < limit:
            composite[j] = True
            j += i
    return count


print(sieve(500000))

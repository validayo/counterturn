"""Shared time-ordered event calendar and independent state snapshots."""

from copy import deepcopy
import heapq


class Calendar(list):
    def schedule(self, event):
        heapq.heappush(self, event)

    def take(self):
        return heapq.heappop(self)

    def ready(self, now):
        return bool(self and self[0][0] <= now)


def restore(checkpoint):
    return deepcopy(checkpoint)


def fields(value, numbers, other):
    if type(value) is not dict or value.keys() != numbers.keys() | other:
        raise ValueError("Unexpected fields")
    for key, (lo, hi) in numbers.items():
        if type(value[key]) is not int or not lo <= value[key] <= hi:
            raise ValueError(key)


def resize_pool(snap, idle, busy, workers):
    now = snap["now"]
    capacity = snap.get("capacity")
    target = capacity[-1][1] if capacity else len(idle) + len(busy)
    if workers is not None:
        if (
            snap["strategy"] is None
            or not now
            or type(workers) is not int
            or not 1 <= workers <= 8
        ):
            raise ValueError("Invalid capacity intervention")
        if target != workers:
            if capacity is None:
                capacity = snap["capacity"] = [[0, target, target]]
            occupied = {event[2] for event in busy}
            idle[:] = [i for i in idle if i < workers]
            idle.extend(i for i in range(target, workers) if i not in occupied)
            target = workers
            capacity.append([now, target, len(idle) + len(busy)])
            # A ready queue is considered at 'now' before any future completion.
    return target, capacity


def finish_worker(w, idle, busy, target, capacity, end):
    if w < target:
        idle.append(w)
    else:
        effective = len(idle) + len(busy)
        if capacity[-1][0] == end:
            capacity[-1][2] = effective
        else:
            capacity.append([end, target, effective])


def worker_time(changes, duration):
    area = sum(
        (b[0] - a[0]) * a[2]
        for a, b in zip(changes, changes[1:] + [[duration]], strict=True)
    )
    return area

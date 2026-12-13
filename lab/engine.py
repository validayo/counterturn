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

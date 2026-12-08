"""A* pathfinding on the tile grid (4-directional movement)."""

from __future__ import annotations

import heapq

from sarashina_ss.world.grid import TileGrid


def astar(
    grid: TileGrid,
    start: tuple[int, int],
    goal: tuple[int, int],
    blocked_extra: set[tuple[int, int]] | None = None,
) -> list[tuple[int, int]] | None:
    """Find a shortest path from ``start`` to ``goal``.

    Args:
        grid: the tile grid.
        start: (x, y) start tile.
        goal: (x, y) goal tile.
        blocked_extra: additional tiles to treat as blocked (e.g. tiles
            to avoid for some other reason).

    Returns:
        The path as a list of (x, y) tiles including both ``start`` and
        ``goal``, or None if unreachable.
    """
    if start == goal:
        return [start]

    def blocked(x: int, y: int) -> bool:
        if (x, y) == goal:
            return False
        if blocked_extra and (x, y) in blocked_extra:
            return True
        return grid.is_blocked(x, y)

    def h(x: int, y: int) -> int:
        return abs(x - goal[0]) + abs(y - goal[1])

    open_heap: list[tuple[int, int, tuple[int, int]]] = [(h(*start), 0, start)]
    came_from: dict[tuple[int, int], tuple[int, int]] = {}
    g_score: dict[tuple[int, int], int] = {start: 0}
    counter = 0

    while open_heap:
        _, _, current = heapq.heappop(open_heap)
        g = g_score[current]
        if current == goal:
            path = [current]
            while current in came_from:
                current = came_from[current]
                path.append(current)
            path.reverse()
            return path
        if g > g_score.get(current, 1 << 30):
            continue
        for nx, ny in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            neighbor = (current[0] + nx, current[1] + ny)
            if not grid.in_bounds(*neighbor) or blocked(*neighbor):
                continue
            tentative = g + 1
            if tentative < g_score.get(neighbor, 1 << 30):
                g_score[neighbor] = tentative
                came_from[neighbor] = current
                counter += 1
                heapq.heappush(open_heap, (tentative + h(*neighbor), counter, neighbor))
    return None


def astar_to_adjacent(
    grid: TileGrid,
    start: tuple[int, int],
    target: tuple[int, int],
    blocked_extra: set[tuple[int, int]] | None = None,
) -> list[tuple[int, int]] | None:
    """Path to ``target`` if walkable, else to the nearest walkable neighbor."""
    if grid.is_walkable(*target) or target == start:
        return astar(grid, start, target, blocked_extra)
    best: list[tuple[int, int]] | None = None
    for nb in grid.neighbors(*target):
        path = astar(grid, start, nb, blocked_extra)
        if path is not None and (best is None or len(path) < len(best)):
            best = path
    return best

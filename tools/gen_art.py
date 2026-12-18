#!/usr/bin/env python3
"""Generates the pixel art of the Dungeon Crawler mod (original art, pure Python, no dependencies).

    python3 tools/gen_art.py            # writes mods/dungeon-crawler/art/

World: 3000x400 logical px, drawn at 2 logical px per art px, in three 1000-px tiles.
Heroes: 16x22 art px at 3x (48x66 logical, feet anchor at 24,64), six classes, three looks.
"""
import os, struct, sys, zlib

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "mods", "dungeon-crawler", "art")


def hexc(s):
    s = s.lstrip("#")
    return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))


class Canvas:
    def __init__(self, w, h, bg=None):
        self.w, self.h = w, h
        self.p = [[None] * w for _ in range(h)]
        if bg:
            for y in range(h):
                self.p[y] = [hexc(bg) if isinstance(bg, str) else bg] * w

    def put(self, x, y, c):
        x, y = int(x), int(y)
        if 0 <= x < self.w and 0 <= y < self.h:
            self.p[y][x] = hexc(c) if isinstance(c, str) else c

    def get(self, x, y):
        return self.p[y][x] if 0 <= x < self.w and 0 <= y < self.h else None

    def rect(self, x, y, w, h, c):
        for j in range(int(y), int(y + h)):
            for i in range(int(x), int(x + w)):
                self.put(i, j, c)

    def line(self, x0, y0, x1, y1, c):
        n = max(abs(x1 - x0), abs(y1 - y0), 1)
        for i in range(n + 1):
            self.put(round(x0 + (x1 - x0) * i / n), round(y0 + (y1 - y0) * i / n), c)

    def ellipse(self, cx, cy, rx, ry, c, ring=False):
        for j in range(int(cy - ry) - 1, int(cy + ry) + 2):
            for i in range(int(cx - rx) - 1, int(cx + rx) + 2):
                d = ((i - cx) / rx) ** 2 + ((j - cy) / ry) ** 2
                if (0.72 < d <= 1.0) if ring else d <= 1.0:
                    self.put(i, j, c)

    def ascii(self, x, y, rows, pal, flip=False):
        for j, row in enumerate(rows):
            row = row[::-1] if flip else row
            for i, ch in enumerate(row):
                if ch in pal:
                    self.put(x + i, y + j, pal[ch])

    def png(self, path, scale=1):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        raw = bytearray()
        for row in self.p:
            line = bytearray()
            for c in row:
                line += bytes((c[0], c[1], c[2], 255)) if c else b"\0\0\0\0"
            full = bytearray()
            for k in range(0, len(line), 4):
                full += line[k:k + 4] * scale
            for _ in range(scale):
                raw += b"\0" + full
        w, h = self.w * scale, self.h * scale

        def chunk(t, d):
            return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

        data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) \
            + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")
        with open(path, "wb") as f:
            f.write(data)


def noise(x, y, seed=0):
    n = (x * 73856093) ^ (y * 19349663) ^ (seed * 83492791)
    n = (n ^ (n >> 13)) * 1274126177
    return ((n ^ (n >> 16)) & 0xFFFF) / 65535.0


def shade(c, k):
    return (max(0, min(255, int(c[0] * k))), max(0, min(255, int(c[1] * k))), max(0, min(255, int(c[2] * k))))


def mix(a, b, t):
    return tuple(int(a[i] * (1 - t) + b[i] * t) for i in range(3))


# ═══════════════════════════════════════════════════════════════════════════
# The world
# ═══════════════════════════════════════════════════════════════════════════

W, H = 1500, 200          # art px (x2 = 3000x400 logical)
WALL_B = 88               # wall bottom (baseboard)
ROOMS = 7
RW = W / ROOMS            # room width in art px
LIGHTS = []               # (x, y, radius, (r,g,b), strength) in art px, applied last


def room_x(i):
    return int(i * RW)


def draw_wall(c):
    for y in range(0, WALL_B):
        for x in range(W):
            row = y // 8
            off = 8 if row % 2 else 0
            bx = (x + off) % 16
            by = y % 8
            brick = ((x + off) // 16, row)
            base = hexc("#3b3a4c")
            k = 0.82 + 0.3 * noise(*brick, 1)
            col = shade(base, k)
            if by == 0 or bx == 0:
                col = shade(base, 0.52)
            elif by == 1 or bx == 1:
                col = shade(col, 1.12)
            elif noise(x, y, 7) > 0.93:
                col = shade(col, 0.88)
            c.put(x, y, col)
    c.rect(0, WALL_B, W, 4, "#26232f")
    c.rect(0, WALL_B, W, 1, "#4a4760")


def draw_floor(c):
    y = WALL_B + 4
    rowh = 9
    ridx = 0
    while y < H:
        for x in range(W):
            w = 26 + (y - WALL_B) // 9
            off = (w // 2) if ridx % 2 else 0
            sx = (x + off) % w
            stone = (x + off) // w
            base = hexc("#4a4858")
            col = shade(base, 0.78 + 0.34 * noise(stone, ridx, 3) - (y - WALL_B) * 0.0012)
            for j in range(rowh):
                yy = y + j
                if yy >= H:
                    break
                cc = col
                if j == 0 or sx == 0:
                    cc = shade(base, 0.45)
                elif j == 1 or sx == 1:
                    cc = shade(col, 1.15)
                elif noise(x, yy, 11) > 0.95:
                    cc = shade(col, 0.85)
                c.put(x, yy, cc)
        y += rowh
        rowh = min(15, rowh + 1) if ridx % 2 else rowh
        ridx += 1


def pillar(c, x):
    c.rect(x - 7, 0, 14, WALL_B + 8, "#2f2d3b")
    c.rect(x - 7, 0, 2, WALL_B + 8, "#4a4760")
    c.rect(x + 5, 0, 2, WALL_B + 8, "#1c1a24")
    c.rect(x - 9, 0, 18, 6, "#3d3b4e")
    c.rect(x - 9, 5, 18, 1, "#1c1a24")
    c.rect(x - 9, WALL_B + 6, 18, 6, "#3d3b4e")
    c.rect(x - 9, WALL_B + 11, 18, 1, "#1c1a24")
    for j in range(8, WALL_B, 6):
        c.rect(x - 2, j, 1, 3, "#3a3849")
    for k in range(5):                                   # moss at the foot
        c.put(x - 6 + k * 3, WALL_B + 4, "#3f6b3a")
        c.put(x - 5 + k * 3, WALL_B + 5, "#2f5230")


def cobweb(c, x, y, d):
    for k in range(7):
        c.line(x, y, x + d * (8 - k), y + k * 2 + (0 if k else 1), "#8a8a9a")
    c.line(x, y, x + d * 8, y, "#8a8a9a")


def sconce(c, x, y):
    c.rect(x - 1, y, 3, 7, "#5a4a30")
    c.rect(x - 2, y + 6, 5, 2, "#3a2f20")
    c.rect(x - 3, y - 2, 7, 2, "#6a5a3a")
    LIGHTS.append((x, y - 6, 46, (255, 150, 60), 0.55))


def banner(c, x, y, col, trim, glyph=None):
    c.rect(x - 7, y, 14, 30, col)
    c.rect(x - 7, y, 14, 2, trim)
    for k in range(5):
        c.rect(x - 7 + k * 3 - (0), y + 30 + (2 - abs(k - 2)) , 3, 1, col)
    c.rect(x - 8, y - 1, 16, 1, "#6a5a3a")
    if glyph == "diamond":
        c.rect(x - 1, y + 10, 2, 2, trim); c.rect(x - 2, y + 12, 4, 2, trim); c.rect(x - 1, y + 14, 2, 2, trim)
    elif glyph == "cross":
        c.rect(x - 1, y + 8, 2, 12, trim); c.rect(x - 4, y + 12, 8, 2, trim)
    elif glyph == "star":
        c.rect(x - 1, y + 9, 2, 10, trim); c.rect(x - 4, y + 13, 8, 2, trim); c.put(x - 3, y + 11, trim); c.put(x + 2, y + 11, trim)


def archery(c, x0):
    for k, tx in enumerate((34, 150)):                    # straw targets on the wall
        x = x0 + tx
        c.ellipse(x, 46, 14, 14, "#caa75a")
        c.ellipse(x, 46, 10, 10, "#f0e8d0"); c.ellipse(x, 46, 7, 7, "#c8402e"); c.ellipse(x, 46, 4, 4, "#f0e8d0"); c.ellipse(x, 46, 2, 2, "#c8402e")
        c.rect(x - 1, 60, 2, 28, "#5a4128")
        for a in range(2):
            c.line(x - 8 + a * 9, 34 + a * 5, x - 2 + a * 4, 44 + a * 2, "#8a6a40"); c.put(x - 8 + a * 9, 34 + a * 5, "#c8402e")
    banner(c, x0 + 92, 8, "#2f5e2c", "#d8c068", "star")
    for k in range(3):                                    # hay bales
        bx = x0 + 168 + k * 14
        c.rect(bx, 96 + (k % 2) * 4, 13, 9, "#c4a24a"); c.rect(bx, 96 + (k % 2) * 4, 13, 1, "#e0c870")
        c.rect(bx, 100 + (k % 2) * 4, 13, 1, "#8a7230")
    c.rect(x0 + 18, 70, 3, 22, "#5a4128")                  # bow rack
    c.rect(x0 + 18, 70, 24, 3, "#5a4128"); c.rect(x0 + 39, 70, 3, 22, "#5a4128")
    for k in range(3):
        c.line(x0 + 24 + k * 5, 74, x0 + 22 + k * 5, 90, "#a07a48")
    sconce(c, x0 + 92, 46)


def sanctum(c, x0):
    for tx in (22, 168):                                  # bookshelves
        x = x0 + tx
        c.rect(x, 14, 28, 76, "#4a3422")
        c.rect(x + 1, 15, 26, 74, "#2c1e14")
        for r in range(4):
            y = 16 + r * 18
            c.rect(x + 1, y + 16, 26, 2, "#5a4128")
            bx = x + 2
            while bx < x + 25:
                bw = 2 + int(noise(bx, r, 5) * 2)
                bh = 10 + int(noise(bx, r, 6) * 5)
                col = ("#7a3fa0", "#a04a6a", "#3f6aa0", "#c0a040", "#4a8a6a", "#a06a3a")[int(noise(bx, r, 9) * 6)]
                c.rect(bx, y + 16 - bh, bw, bh, col); c.rect(bx, y + 16 - bh, 1, bh, shade(hexc(col), 1.3))
                bx += bw + (1 if noise(bx, r, 4) > 0.8 else 0)
    c.rect(x0 + 80, 52, 56, 2, "#8a60c0")                  # a runed archway above the circle
    banner(c, x0 + 108, 8, "#4a2f7a", "#c8a0f0", "diamond")
    c.rect(x0 + 62, 82, 22, 10, "#3a2f20"); c.ellipse(x0 + 73, 78, 6, 6, "#7ad0f0"); c.ellipse(x0 + 71, 76, 2, 2, "#d8f4ff")
    c.rect(x0 + 69, 84, 8, 8, "#2a2018")
    LIGHTS.append((x0 + 73, 78, 40, (110, 190, 255), 0.5))
    cx, cy = x0 + 128, 140                                 # rune circle on the floor
    c.ellipse(cx, cy, 46, 16, "#9a60e0", ring=True)
    c.ellipse(cx, cy, 34, 11, "#6a3aa8", ring=True)
    for k in range(10):
        import math
        a = k / 10 * 6.2832
        c.rect(cx + math.cos(a) * 40, cy + math.sin(a) * 13.5, 2, 2, "#e0c8ff")
    c.line(cx - 30, cy, cx + 30, cy, "#6a3aa8")
    LIGHTS.append((cx, cy, 56, (160, 90, 255), 0.45))
    sconce(c, x0 + 108, 52)


def forge(c, x0):
    fx = x0 + 70                                           # furnace
    c.rect(fx, 22, 70, 68, "#2a2830"); c.rect(fx + 2, 24, 66, 66, "#3a3844")
    c.rect(fx + 14, 44, 42, 44, "#17120f")
    c.rect(fx + 18, 56, 34, 32, "#e8631a"); c.rect(fx + 24, 64, 22, 24, "#ffb43a"); c.rect(fx + 30, 72, 10, 16, "#fff0a0")
    c.rect(fx + 10, 40, 50, 6, "#4a4856")
    c.rect(fx + 26, 0, 18, 24, "#2a2830")                  # chimney
    LIGHTS.append((fx + 35, 70, 90, (255, 120, 30), 0.85))
    for k in range(3):                                      # tools on the wall
        c.rect(x0 + 18 + k * 9, 26, 2, 30, "#7a7a86"); c.rect(x0 + 15 + k * 9, 26, 8, 5, "#9a9aa8")
    c.rect(x0 + 160, 30, 3, 36, "#5a4128"); c.rect(x0 + 152, 30, 20, 8, "#8a8a98")
    ax = x0 + 150                                           # anvil
    c.rect(ax, 108, 22, 6, "#2f2f3a"); c.rect(ax + 4, 114, 14, 6, "#3a3a46"); c.rect(ax - 4, 106, 30, 3, "#6a6a78"); c.rect(ax - 4, 106, 30, 1, "#9a9aa8")
    c.rect(x0 + 24, 104, 24, 14, "#5a4128"); c.rect(x0 + 24, 104, 24, 2, "#7a5a38")   # crate with ingots
    for k in range(3):
        c.rect(x0 + 27 + k * 7, 100, 6, 4, "#c0a050")
    banner(c, x0 + 42, 10, "#7a3a1a", "#e0a050", "diamond")


def camp(c, x0):
    cx = x0 + 107
    c.ellipse(cx, 140, 34, 12, "#2a2630")
    for k in range(14):                                     # ring of stones
        import math
        a = k / 14 * 6.2832
        c.rect(cx + math.cos(a) * 30 - 2, 140 + math.sin(a) * 10 - 1, 5, 3, "#6a6878")
    c.ellipse(cx, 140, 22, 7, "#17130f")
    LIGHTS.append((cx, 128, 100, (255, 150, 50), 0.8))
    for k, bx in enumerate((18, 160)):                      # bedrolls
        c.rect(x0 + bx, 100, 32, 8, "#6a4a3a"); c.rect(x0 + bx, 100, 32, 2, "#8a6a52"); c.rect(x0 + bx, 98, 9, 5, "#d8d0b8")
    c.rect(x0 + 100, 12, 14, 30, "#2a2630")
    banner(c, x0 + 50, 14, "#3a3a4e", "#8a8aa8")
    banner(c, x0 + 164, 14, "#3a3a4e", "#8a8aa8")
    for k in range(5):
        c.put(x0 + 20 + k * 40, WALL_B - 2 - k % 3, "#3f6b3a")


def chapel(c, x0):
    wx = x0 + 107                                           # stained glass
    c.rect(wx - 18, 14, 36, 60, "#2a2838")
    for j in range(14, 74):
        for i in range(-16, 17):
            top = j < 30 and (i * i) / 256 + ((30 - j) ** 2) / 256 > 1
            if top:
                continue
            col = ("#4a8ad0", "#e0b840", "#c8502e", "#5ab08a")[(abs(i) // 6 + j // 10) % 4]
            c.put(wx + i, j, shade(hexc(col), 0.85 + 0.2 * noise(i, j, 2)))
    c.rect(wx - 1, 14, 2, 60, "#2a2838"); c.rect(wx - 16, 44, 32, 2, "#2a2838")
    LIGHTS.append((wx, 90, 80, (170, 200, 255), 0.5))
    ax = x0 + 80                                            # altar
    c.rect(ax, 74, 54, 18, "#8a8898"); c.rect(ax - 2, 72, 58, 3, "#b0aebe"); c.rect(ax + 6, 74, 42, 3, "#e8e0d0")
    c.rect(ax + 2, 62, 3, 10, "#e8e0d0"); c.rect(ax + 49, 62, 3, 10, "#e8e0d0")
    c.rect(ax + 2, 59, 3, 3, "#ffd060"); c.rect(ax + 49, 59, 3, 3, "#ffd060")
    LIGHTS.append((ax + 3, 58, 34, (255, 200, 90), 0.5)); LIGHTS.append((ax + 50, 58, 34, (255, 200, 90), 0.5))
    c.rect(ax + 24, 58, 6, 14, "#e8c860"); c.rect(ax + 21, 62, 12, 3, "#e8c860")
    banner(c, x0 + 28, 10, "#e8e0d0", "#d8a830", "cross")
    banner(c, x0 + 186, 10, "#e8e0d0", "#d8a830", "cross")
    for k in range(6):                                      # red runner
        c.rect(x0 + 90 - k * 3, 118 + k * 10, 34 + k * 6, 9, "#7a2530")
        c.rect(x0 + 90 - k * 3, 118 + k * 10, 34 + k * 6, 1, "#c8a040")
    for yy in (100, 120):                                   # pews
        c.rect(x0 + 10, yy, 40, 5, "#5a4128"); c.rect(x0 + 10, yy - 7, 40, 2, "#6a4a30")
        c.rect(x0 + 164, yy, 40, 5, "#5a4128"); c.rect(x0 + 164, yy - 7, 40, 2, "#6a4a30")


def den(c, x0):
    for k, (bx, by) in enumerate(((20, 90), (40, 90), (30, 80))):   # crates
        c.rect(x0 + bx, by, 18, 18, "#6a4a2a"); c.rect(x0 + bx, by, 18, 2, "#8a6a42"); c.rect(x0 + bx + 8, by, 2, 18, "#4a3220")
    for k in range(2):                                      # barrels
        bx = x0 + 150 + k * 22
        c.rect(bx, 78, 18, 26, "#5a3a22"); c.rect(bx, 84, 18, 2, "#2a2018"); c.rect(bx, 96, 18, 2, "#2a2018"); c.rect(bx + 2, 78, 3, 26, "#7a5232")
    for k in range(4):                                      # wanted posters
        c.rect(x0 + 70 + k * 22, 20 + (k % 2) * 6, 14, 18, "#d8c898"); c.rect(x0 + 73 + k * 22, 25 + (k % 2) * 6, 8, 6, "#6a5a3a"); c.rect(x0 + 72 + k * 22, 33 + (k % 2) * 6, 10, 1, "#6a5a3a")
    for k in range(3):                                      # gold piles
        gx = x0 + 100 + k * 26; gy = 112 + k * 6
        c.ellipse(gx, gy, 12, 5, "#e0b030"); c.ellipse(gx - 1, gy - 2, 8, 3, "#f8d860")
        for q in range(5):
            c.put(gx - 6 + q * 3, gy - 4 + (q % 2), "#fff0a0")
    c.rect(x0 + 100, 6, 2, 22, "#5a4a30"); c.rect(x0 + 96, 28, 10, 12, "#4aa04a"); c.rect(x0 + 98, 30, 6, 8, "#b0f0a0")
    LIGHTS.append((x0 + 101, 34, 60, (90, 230, 110), 0.5))
    banner(c, x0 + 200, 12, "#1c2a3a", "#6ba0d4", "diamond")


def guard(c, x0):
    for k in range(3):                                      # weapon racks
        rx = x0 + 18 + k * 30
        c.rect(rx, 40, 22, 4, "#5a4128"); c.rect(rx, 40, 3, 48, "#5a4128"); c.rect(rx + 19, 40, 3, 48, "#5a4128")
        for q in range(3):
            c.line(rx + 4 + q * 6, 44, rx + 4 + q * 6, 84, "#b0b0c0")
            c.rect(rx + 3 + q * 6, 52, 3, 2, "#6a6a78")
    for k in range(2):                                      # shields on the wall
        sx = x0 + 128 + k * 30
        c.rect(sx, 28, 18, 22, "#a02a2a"); c.rect(sx, 28, 18, 2, "#c8ccd8"); c.rect(sx + 8, 28, 2, 22, "#c8ccd8"); c.rect(sx + 2, 48, 14, 2, "#c8ccd8")
    banner(c, x0 + 88, 8, "#7a1f1f", "#d8c068", "diamond")
    for k in range(2):                                      # bunks
        bx = x0 + 150 + k * 6; by = 100 + k * 14
        c.rect(bx, by, 54, 8, "#6a4a3a"); c.rect(bx, by, 54, 2, "#8a6a52"); c.rect(bx + 40, by - 2, 12, 5, "#d8d0b8")
        c.rect(bx, by + 8, 3, 8, "#4a3220"); c.rect(bx + 51, by + 8, 3, 8, "#4a3220")
    c.rect(x0 + 22, 104, 40, 5, "#5a4128"); c.rect(x0 + 26, 109, 3, 12, "#4a3220"); c.rect(x0 + 55, 109, 3, 12, "#4a3220")
    c.rect(x0 + 34, 100, 6, 4, "#c8ccd8"); c.rect(x0 + 44, 100, 6, 4, "#d8c068")
    sconce(c, x0 + 88, 52)


def apply_lights(c):
    # warm up the wall and floor around every light; keep it cheap by bounding boxes
    for (lx, ly, r, col, k) in LIGHTS:
        for y in range(max(0, ly - r), min(c.h, ly + r)):
            for x in range(max(0, lx - r), min(c.w, lx + r)):
                p = c.p[y][x]
                if not p:
                    continue
                d = ((x - lx) ** 2 + ((y - ly) * 1.4) ** 2) ** 0.5 / r
                if d >= 1:
                    continue
                t = (1 - d) ** 2 * k
                c.p[y][x] = (min(255, int(p[0] + col[0] * t * 0.55)), min(255, int(p[1] + col[1] * t * 0.45)), min(255, int(p[2] + col[2] * t * 0.4)))


def darken(c):
    for y in range(c.h):
        for x in range(c.w):
            p = c.p[y][x]
            if not p:
                continue
            k = 1.0
            if y < 14:
                k *= 0.55 + 0.45 * (y / 14)               # ceiling shadow
            if y > 150:
                k *= 1.0 - (y - 150) / 50 * 0.45           # front floor fades out
            ex = min(x % RW, RW - (x % RW))
            if ex < 6:
                k *= 0.8 + ex * 0.03
            c.p[y][x] = shade(p, k * 0.78)                 # the whole dungeon is a bit dim


def build_world():
    LIGHTS.clear()
    c = Canvas(W, H)
    draw_wall(c)
    draw_floor(c)
    dress = (archery, sanctum, forge, camp, chapel, den, guard)
    for i, f in enumerate(dress):
        f(c, room_x(i))
    for i in range(ROOMS + 1):
        x = int(i * RW)
        if 4 < x < W - 4:
            pillar(c, x)
            cobweb(c, x + 8, 6, 1); cobweb(c, x - 8, 6, -1)
    # end caps
    c.rect(0, 0, 8, WALL_B + 12, "#1c1a24"); c.rect(W - 8, 0, 8, WALL_B + 12, "#1c1a24")
    # damp patches on the floor
    for k in range(30):
        x = int(noise(k, 1, 77) * W); y = 100 + int(noise(k, 2, 77) * 90)
        c.ellipse(x, y, 5 + noise(k, 3, 77) * 6, 2, "#3a4a52")
    apply_lights(c)
    darken(c)
    for k in range(3):
        t = Canvas(W // 3, H)
        for y in range(H):
            t.p[y] = c.p[y][k * (W // 3):(k + 1) * (W // 3)]
        t.png(os.path.join(OUT, "monde", f"tile-{k}.png"), 2)
    mini = Canvas(W // 6, H // 6)
    for y in range(mini.h):
        for x in range(mini.w):
            mini.p[y][x] = c.p[y * 6 + 3][x * 6 + 3]
    mini.png(os.path.join(OUT, "monde", "minimap.png"), 1)


# ═══════════════════════════════════════════════════════════════════════════
# Heroes
# ═══════════════════════════════════════════════════════════════════════════

SKINS = [("#e8b88a", "#4a3020"), ("#c68a5c", "#d8b040"), ("#7aa05a", "#2a2a2a")]   # human, tan elf-ish, orc
CLS = {
    "mage":      dict(main="#6a3fa0", trim="#b890f0", hat="#50307f", boots="#2a1a40"),
    "artificer": dict(main="#b87333", trim="#e0b060", hat="#8a8a96", boots="#3a2a1a"),
    "cleric":    dict(main="#e8e0d0", trim="#e8b840", hat="#e8e0d0", boots="#8a6a3a"),
    "ranger":    dict(main="#3f7a3a", trim="#8a5a2a", hat="#2f5e2c", boots="#4a3220"),
    "rogue":     dict(main="#3a3f55", trim="#6ba0d4", hat="#262a3a", boots="#1a1a24"),
    "fighter":   dict(main="#8a2a2a", trim="#c8ccd8", hat="#9aa0b0", boots="#3a2a1a"),
}


def draw_hero(cls, look, pose, frame, facing):
    c = Canvas(16, 22)
    K = CLS[cls]
    skin, hair = (hexc(s) for s in SKINS[look])
    main, trim, hat, boots = (hexc(K[k]) for k in ("main", "trim", "hat", "boots"))
    dark = hexc("#14110f")
    sit = pose == "rest"
    oy = 1 if (pose == "idle" and frame == 1) or (sit and frame == 1) else 0
    if pose == "walk":
        oy = 1 if frame == 1 else 0
    top = 8 if sit else 3                                  # head top row
    ty = top + 6                                           # torso top row
    leg_top = 17 if not sit else 17
    # legs
    if sit:
        c.rect(5, 18, 8, 2, main); c.rect(11, 18, 3, 3, boots)
    elif pose == "walk":
        if frame == 0:
            c.rect(4, 16, 2, 5, main); c.rect(4, 20, 3, 2, boots); c.rect(9, 16, 2, 5, main); c.rect(9, 20, 3, 2, boots)
        else:
            c.rect(6, 16, 2, 5, main); c.rect(6, 20, 3, 2, boots); c.rect(8, 16, 2, 4, main); c.rect(8, 19, 3, 2, boots)
    else:
        c.rect(5, 16, 2, 5, main); c.rect(5, 20, 3, 2, boots); c.rect(8, 16, 2, 5, main); c.rect(8, 20, 3, 2, boots)
    # torso
    bot = 17 if sit else 16
    c.rect(5, ty + oy, 6, bot - ty - oy, main)
    c.rect(5, bot - 2, 6, 1, trim)                          # belt
    if cls == "mage" and not sit:
        c.rect(4, 15, 8, 4, main); c.rect(4, 18, 8, 1, trim)
    if cls == "cleric":
        c.rect(7, ty + oy, 2, bot - ty - oy, trim)
    if cls == "fighter":
        c.rect(5, ty + oy, 6, 2, trim)
    if cls == "ranger":
        c.rect(4, ty + oy - 1 + 1, 1, 5, hexc("#8a5a2a")); c.put(3, ty + oy, hexc("#c8b070"))     # quiver
    # head
    c.rect(5, top + oy, 6, 6, skin)
    c.put(9, top + 2 + oy, dark); c.put(11, top + 3 + oy, skin)
    c.rect(5, top + oy, 6, 1, hair); c.rect(5, top + oy, 1, 4, hair)
    # headgear
    if cls == "mage":
        c.rect(4, top - 1 + oy, 8, 2, hat); c.rect(5, top - 4 + oy, 5, 3, hat); c.rect(6, top - 6 + oy, 3, 2, hat); c.put(7, top - 7 + oy, hat); c.rect(4, top - 1 + oy, 8, 1, trim)
    elif cls == "artificer":
        c.rect(4, top - 1 + oy, 8, 3, hat); c.rect(4, top + 1 + oy, 8, 1, trim); c.rect(8, top + 2 + oy, 3, 2, hexc("#7ad0f0")); c.rect(8, top + 2 + oy, 1, 2, dark)
    elif cls == "cleric":
        c.rect(4, top - 1 + oy, 7, 3, hat); c.rect(4, top + oy, 1, 7, hat); c.rect(5, top - 2 + oy, 5, 1, trim)
    elif cls == "ranger":
        c.rect(4, top - 1 + oy, 8, 3, hat); c.rect(4, top + oy, 2, 6, hat); c.put(12, top + oy, hat)
    elif cls == "rogue":
        c.rect(4, top - 1 + oy, 8, 3, hat); c.rect(4, top + oy, 2, 7, hat); c.rect(7, top + 3 + oy, 4, 2, hat)
    elif cls == "fighter":
        c.rect(4, top - 1 + oy, 8, 3, hat); c.rect(7, top - 3 + oy, 2, 3, hexc("#c8402e")); c.rect(4, top + 1 + oy, 8, 1, hexc("#6a6a78")); c.rect(7, top + 2 + oy, 1, 3, hexc("#6a6a78"))
    # weapon
    hx, hy = 11, ty + 2 + oy
    steel = hexc("#c8ccd8"); wood = hexc("#7a5a38"); gold = hexc("#f0c040")
    if sit:
        pass
    elif pose == "work":
        up = frame == 0
        tx, ty2 = (hx + 1, hy - 8) if up else (hx + 5, hy + 1)
        if cls == "ranger":
            bx = hx + 2
            for j in range(-4, 5):
                c.put(bx + (1 if abs(j) < 3 else 0) - (1 if abs(j) > 3 else 0), hy + j, wood)
            c.line(bx - (1 if not up else 0), hy - 4, bx - (3 if not up else 0), hy, hexc("#e0e0e0")); c.line(bx - (3 if not up else 0), hy, bx - (1 if not up else 0), hy + 4, hexc("#e0e0e0"))
            if not up:
                c.line(hx - 2, hy, hx + 8, hy, hexc("#d8d8d8")); c.put(hx + 9, hy, steel); c.put(hx + 10, hy, gold)
        else:
            c.line(hx, hy, tx, ty2, wood if cls != "fighter" and cls != "rogue" else steel)
            if cls == "mage":
                c.rect(tx - 1, ty2 - 1, 3, 3, hexc("#7ad0f0")); c.put(tx, ty2, hexc("#ffffff"))
                if not up:
                    for dx, dy in ((2, -2), (3, 1), (1, 3), (4, -1), (2, 0)):
                        c.put(tx + dx, ty2 + dy, hexc("#d8f4ff"))
            elif cls == "artificer":
                c.rect(tx - 1, ty2 - 1, 4, 3, steel); c.rect(tx - 1, ty2 - 1, 4, 1, hexc("#e8ecf8"))
                if not up:
                    for dx, dy in ((3, -2), (4, 0), (3, 2)):
                        c.put(tx + dx, ty2 + dy, hexc("#ffd060"))
            elif cls == "cleric":
                c.rect(tx - 1, ty2 - 1, 3, 3, gold)
                if not up:
                    c.ellipse(tx, ty2, 4, 4, hexc("#fff0a0"), ring=True)
            elif cls == "fighter":
                c.put(tx, ty2, hexc("#ffffff")); c.rect(hx - 1, hy, 3, 1, gold)
                if not up:
                    c.rect(9, ty + 1 + oy, 3, 5, hexc("#a02a2a")); c.rect(9, ty + 1 + oy, 3, 1, steel)
            elif cls == "rogue":
                c.put(tx, ty2, hexc("#ffffff"))
                if not up:
                    c.line(tx + 1, ty2 - 1, tx + 3, ty2 - 2, hexc("#ffffff")); c.line(tx + 1, ty2 + 1, tx + 3, ty2 + 2, hexc("#ffffff"))
        c.put(hx, hy, skin)
    else:
        top_y = hy - 9 if cls in ("mage", "cleric", "fighter") else hy - 6
        if cls == "ranger":
            for j in range(-4, 5):
                c.put(hx + 2 + (1 if abs(j) < 3 else 0), hy + j, wood)
            c.line(hx + 2, hy - 4, hx + 2, hy + 4, hexc("#e0e0e0"))
        else:
            c.line(hx, hy, hx + 1, top_y, wood if cls in ("mage", "cleric", "artificer") else steel)
            if cls == "mage":
                c.rect(hx, top_y - 1, 3, 3, hexc("#7ad0f0"))
            elif cls == "artificer":
                c.rect(hx - 1, top_y - 1, 4, 3, steel)
            elif cls == "cleric":
                c.rect(hx, top_y - 1, 3, 3, gold)
            elif cls == "fighter":
                c.rect(hx - 1, hy - 3, 3, 1, gold); c.rect(9, ty + 1 + oy, 3, 5, hexc("#a02a2a")); c.rect(9, ty + 1 + oy, 3, 1, steel)
        c.put(hx, hy, skin)
    if facing < 0:
        c.p = [row[::-1] for row in c.p]
    return c


def build_heroes():
    for cls in CLS:
        for look in range(3):
            for name, pose, frame, facing in (
                ("idle_a", "idle", 0, 1), ("idle_b", "idle", 1, 1),
                ("walkr_a", "walk", 0, 1), ("walkr_b", "walk", 1, 1),
                ("walkl_a", "walk", 0, -1), ("walkl_b", "walk", 1, -1),
                ("work_a", "work", 0, 1), ("work_b", "work", 1, 1),
                ("rest_a", "rest", 0, 1), ("rest_b", "rest", 1, 1),
            ):
                draw_hero(cls, look, pose, frame, facing).png(os.path.join(OUT, "heros", f"{cls}{look}", f"{name}.png"), 3)


# ═══════════════════════════════════════════════════════════════════════════
# Monsters and props
# ═══════════════════════════════════════════════════════════════════════════

MOBS = {
    "slime": ({"b": "#1f5a2a", "g": "#4ab04a", "l": "#8ae08a", "e": "#ffffff", "k": "#101010", "m": "#1f3a20"}, [
        "................", "................", "................", "................", "................",
        "......bbbb......", "....bbggggbb....", "...bgglllggggb..", "..bgglllggggggb.", "..bgeekggeekggb.",
        "..bggggggggggggb", "..bgggggmmmgggb.", "..bggggggggggb..", "...bbbbbbbbbbb..", "................", "................"]),
    "skeleton": ({"w": "#e8e4d4", "k": "#14110f", "d": "#8a8678", "s": "#c8ccd8"}, [
        "................", ".....wwwww......", "....wwwwwww.....", "....wkwwwkw.....", "....wwwwwww.....", ".....wwkww......",
        ".....wwwww......", "......www.......", "....wwwwwww..s..", "...w.wwdww.w.s..", "...w.wwwww.w.s..", "...w.wwdww.wss..",
        ".....w...w...s..", ".....w...w......", "....ww...ww.....", "................"]),
    "goblin": ({"g": "#6aa04a", "e": "#ffe060", "m": "#2a1a1a", "b": "#6a4a2a", "k": "#3a2a1a", "s": "#a0a0b0"}, [
        "................", "................", "..g..gggg..g....", "...ggggggggg....", "....geggge......", "....gggggg......",
        "....ggmmgg......", ".....gggg....s..", "....bbbbbbb..s..", "...gbbbbbbbg.s..", "...g.bbbbb.gss..", ".....bbbbb..s...",
        ".....gg.gg......", ".....gg.gg......", "....kkk.kkk.....", "................"]),
    "bat": ({"w": "#5a4a7a", "b": "#2a2038", "e": "#ff5050", "l": "#7a6a9a"}, [
        "................", "................", "................", ".w..........w...", ".ww...bb...ww...", ".wwww.bbbb.www..",
        "..wwwbbeebwww...", "...wwbbbbbww....", "....w.bbbb.w....", ".......bb.......", "................", "................",
        "................", "................", "................", "................"]),
    "spider": ({"s": "#6a5a7a", "e": "#ff4040", "p": "#8a6a9a"}, [
        "................", "................", "................", "................", "..s....ss....s..", "...s..ssss..s...",
        "....sssssssss...", "..sssseppessss..", "...s.ssssss.s...", "..s...s..s...s..", ".s...s....s...s.", "................",
        "................", "................", "................", "................"]),
}


def build_mobs():
    for name, (pal, rows) in MOBS.items():
        rows = [(r + "." * 16)[:16] for r in rows] + ["." * 16] * (16 - len(rows))
        a = Canvas(16, 16); a.ascii(0, 0, rows, pal)
        b = Canvas(16, 16); b.ascii(0, 1, rows[:-1], pal)
        h = Canvas(16, 16)
        for y in range(16):
            for x in range(16):
                p = a.p[y][x]
                if p:
                    h.p[y][x] = mix(p, (255, 255, 255), 0.8)
        for k, cv in (("a", a), ("b", b), ("hit", h)):
            cv.png(os.path.join(OUT, "mobs", f"{name}_{k}.png"), 3)


def build_props():
    pal = {"w": "#6a4a2a", "d": "#3a2818", "g": "#e0b030", "l": "#f8d860", "s": "#8a8a98", "o": "#ffb43a", "y": "#fff0a0", "r": "#e8631a", "k": "#2a2018"}
    closed = ["................", "...dddddddddd...", "..dwwwwwwwwwwd..", "..dwwwwwwwwwwd..", "..dggggggggggd..", "..dwwwwgwwwwwd..",
              "..dwwwwwwwwwwd..", "..dwwwwwwwwwwd..", "..dddddddddddd.."]
    opened = ["...dddddddddd...", "..dwwwwwwwwwwd..", "..dwwwwwwwwwwd..", "..ddddddddddd...", "..kkkkkkkkkkkk..", "..kllggllgllgk..",
              "..dglgllgglgwd..", "..dwwwwwwwwwwd..", "..dddddddddddd.."]
    for name, rows in (("chest_closed", closed), ("chest_open", opened)):
        cv = Canvas(16, 10); cv.ascii(0, 1, rows, pal); cv.png(os.path.join(OUT, "props", name + ".png"), 3)
    logs = ["................", "................", "................", "................", "................", "................", "................",
            "................", "................", "....wwwwwwww....", "..dwwwwwwwwwwd..", "...dddwwwwddd...", "................", "................"]
    fa = ["................", "................", "......r.........", ".....rro....r...", "....rrooo..rr...", "....roooor.ror..", "...rooyyoorroor.", "...roooyyooooor.",
          "....ooyyyyooor..", ".....oyyyyoor...", "....wwwwwwww....", "..dwwwwwwwwwwd..", "...dddwwwwddd..."]
    fb = ["................", "................", "........r.......", "....r...rr......", "...rr..rooo.....", "...ror.roooor...", "..rroor.oyyoor..", "..rooooryyyooor.",
          "...rooyyyyyoor..", "....ooyyyyoor...", "....wwwwwwww....", "..dwwwwwwwwwwd..", "...dddwwwwddd..."]
    for name, rows in (("fire_a", fa), ("fire_b", fb)):
        rows = [(r + "." * 16)[:16] for r in rows]
        cv = Canvas(16, 13); cv.ascii(0, 0, rows, pal); cv.png(os.path.join(OUT, "props", name + ".png"), 3)
    tf_a = [".r.", "ror", "roo", "ooy", "ooy", ".oy"]; tf_b = ["..r", ".rr", "roo", "ooy", "ooy", ".oy"]
    for name, rows in (("torch_a", tf_a), ("torch_b", tf_b)):
        cv = Canvas(3, 6); cv.ascii(0, 0, rows, pal); cv.png(os.path.join(OUT, "props", name + ".png"), 4)
    red = {"r": "#d8402e", "w": "#ffffff", "k": "#5a1a14"}
    gold = {"r": "#e0a830", "w": "#ffffff", "k": "#6a4a10"}
    bang = ["kkkkkkkkk", "krrrrrrrk", "krrrwrrrk", "krrrwrrrk", "krrrwrrrk", "krrrwrrrk", "krrrrrrrk", "krrrwrrrk", "krrrrrrrk", "kkkrrrkkk", "...kkk..."]
    ques = ["kkkkkkkkk", "krrrrrrrk", "krrwwwrrk", "krwrrrwrk", "krrrrwwrk", "krrrwwrrk", "krrrwrrrk", "krrrrrrrk", "krrrwrrrk", "kkkrrrkkk", "...kkk..."]
    for name, rows, pl in (("bang", bang, red), ("ques", ques, gold)):
        cv = Canvas(9, 11); cv.ascii(0, 0, rows, pl); cv.png(os.path.join(OUT, "props", name + ".png"), 3)
    sk = ["..wwww..", ".wwwwww.", ".wkwwkw.", ".wwwwww.", "..wkkw..", "..w..w.."]
    cv = Canvas(8, 6); cv.ascii(0, 0, sk, {"w": "#e8e4d4", "k": "#14110f"}); cv.png(os.path.join(OUT, "props", "skull.png"), 3)


if __name__ == "__main__":
    build_props(); build_mobs(); build_heroes(); build_world()
    n = sum(len(f) for _, _, f in os.walk(OUT))
    print(f"wrote {n} files to {os.path.normpath(OUT)}")

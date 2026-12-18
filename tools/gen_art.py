#!/usr/bin/env python3
"""Generates the pixel art of the Dungeon Crawler mod (original art, pure Python, no dependencies).

    python3 tools/gen_art.py            # writes mods/dungeon-crawler/art/

World: 3600x300 logical px, drawn at 2 logical px per art px, in three 1200-px tiles:
six class rooms (428 px each) and the Dragon's Lair (1032 px) on the right.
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
        n = int(max(abs(x1 - x0), abs(y1 - y0), 1))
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
# The world: an isometric-flavoured strip. Brick back wall, a 2:1 diamond-tiled floor, iso blocks for
# furniture, short divider walls between the rooms. Rooms left to right (art px, x2 = logical):
# dormitory, library, alchemy lab, training hall, archery range, chapel, thieves' den, gate post, lair.
# ═══════════════════════════════════════════════════════════════════════════

import math

W, H = 1800, 150          # art px (x2 = 3600x300 logical)
WALL_B = 66               # back wall bottom; the floor starts here
ROOMS = [("dorm", 0, 200), ("library", 200, 370), ("alchemy", 370, 540), ("training", 540, 710), ("archery", 710, 880),
         ("chapel", 880, 1050), ("den", 1050, 1220), ("post", 1220, 1350), ("lair", 1350, 1800)]
EDGES = [r[1] for r in ROOMS] + [W]
LIGHTS = []               # (x, y, radius, (r,g,b), strength) in art px, applied last
BED_CENTRES = [(36, 96), (100, 96), (164, 96), (36, 126), (100, 126), (164, 126)]   # top-face centres of the beds, relative to the dorm


def poly(c, pts, col):
    ys = [p[1] for p in pts]
    for y in range(int(min(ys)), int(max(ys)) + 1):
        yc = y + 0.5
        xs = []
        for k in range(len(pts)):
            (xa, ya), (xb, yb) = pts[k], pts[(k + 1) % len(pts)]
            if (ya <= yc < yb) or (yb <= yc < ya):
                xs.append(xa + (yc - ya) * (xb - xa) / (yb - ya))
        xs.sort()
        for q in range(0, len(xs) - 1, 2):
            for x in range(int(math.ceil(xs[q] - 0.5)), int(math.floor(xs[q + 1] - 0.5)) + 1):
                c.put(x, y, col)


def iso_box(c, cx, cy, w, d, h, col, top=None):
    """An isometric block standing on the floor; (cx, cy) is the centre of its footprint. w runs down-right, d down-left."""
    base = hexc(col) if isinstance(col, str) else col
    x, y = cx - (w - d) / 2, cy - (w + d) / 4
    B, R, F, L = (x, y), (x + w, y + w / 2), (x + w - d, y + w / 2 + d / 2), (x - d, y + d / 2)
    up = lambda p: (p[0], p[1] - h)
    poly(c, [L, F, up(F), up(L)], shade(base, 0.72))
    poly(c, [F, R, up(R), up(F)], shade(base, 0.5))
    poly(c, [up(B), up(R), up(F), up(L)], hexc(top) if top else shade(base, 1.08))
    hi = shade(base, 1.35)
    c.line(*up(L), *up(B), hi); c.line(*up(B), *up(R), hi)
    c.line(*up(L), *L, shade(base, 0.35)); c.line(*up(F), *F, shade(base, 0.35)); c.line(*up(R), *R, shade(base, 0.35))


def draw_wall(c, x0, x1, base):
    b = hexc(base)
    for y in range(0, WALL_B):
        for x in range(x0, x1):
            row = y // 8
            off = 8 if row % 2 else 0
            bx = (x + off) % 16
            by = y % 8
            col = shade(b, 0.82 + 0.3 * noise((x + off) // 16, row, 1))
            if by == 0 or bx == 0:
                col = shade(b, 0.52)
            elif by == 1 or bx == 1:
                col = shade(col, 1.12)
            elif noise(x, y, 7) > 0.93:
                col = shade(col, 0.88)
            c.put(x, y, col)
    c.rect(x0, WALL_B - 3, x1 - x0, 3, shade(b, 0.55))
    c.rect(x0, WALL_B - 3, x1 - x0, 1, shade(b, 1.1))


def draw_floor(c, x0, x1, base, alt):
    b, a = hexc(base), hexc(alt)
    for y in range(WALL_B, H):
        dy = y - WALL_B
        for x in range(x0, x1):
            u, v = (x + 2 * dy) / 32.0, (x - 2 * dy) / 32.0
            iu, iv = math.floor(u), math.floor(v)
            fu, fv = u - iu, v - iv
            col = shade(b if (iu + iv) % 2 == 0 else a, 0.9 + 0.2 * noise(iu, iv, 3))
            if fu < 0.05 or fv < 0.05:
                col = shade(b, 0.5)
            elif fu < 0.1 or fv < 0.1:
                col = shade(col, 1.14)
            elif noise(x, y, 11) > 0.96:
                col = shade(col, 0.88)
            c.put(x, y, col)


def pillar(c, x):
    c.rect(x - 7, 0, 14, WALL_B + 4, "#2f2d3b")
    c.rect(x - 7, 0, 2, WALL_B + 4, "#4a4760"); c.rect(x + 5, 0, 2, WALL_B + 4, "#1c1a24")
    c.rect(x - 9, 0, 18, 5, "#3d3b4e"); c.rect(x - 9, WALL_B - 2, 18, 5, "#3d3b4e")


def cobweb(c, x, y, d):
    for k in range(6):
        c.line(x, y, x + d * (7 - k), y + k * 2 + (0 if k else 1), "#8a8a9a")
    c.line(x, y, x + d * 7, y, "#8a8a9a")


def sconce(c, x, y):
    c.rect(x - 1, y, 3, 7, "#5a4a30"); c.rect(x - 2, y + 6, 5, 2, "#3a2f20"); c.rect(x - 3, y - 2, 7, 2, "#6a5a3a")
    LIGHTS.append((x, y - 6, 44, (255, 150, 60), 0.55))


def banner(c, x, y, col, trim, glyph=None):
    c.rect(x - 7, y, 14, 26, col); c.rect(x - 7, y, 14, 2, trim)
    for k in range(5):
        c.rect(x - 7 + k * 3, y + 26 + (2 - abs(k - 2)), 3, 1, col)
    c.rect(x - 8, y - 1, 16, 1, "#6a5a3a")
    if glyph == "diamond":
        c.rect(x - 1, y + 8, 2, 2, trim); c.rect(x - 2, y + 10, 4, 2, trim); c.rect(x - 1, y + 12, 2, 2, trim)
    elif glyph == "cross":
        c.rect(x - 1, y + 6, 2, 12, trim); c.rect(x - 4, y + 10, 8, 2, trim)
    elif glyph == "star":
        c.rect(x - 1, y + 7, 2, 10, trim); c.rect(x - 4, y + 11, 8, 2, trim); c.put(x - 3, y + 9, trim); c.put(x + 2, y + 9, trim)


def barrel(c, cx, cy, col="#5a3a22"):
    c.ellipse(cx, cy, 8, 3, "#15121a")
    c.rect(cx - 8, cy - 17, 16, 17, col); c.rect(cx - 6, cy - 17, 3, 17, shade(hexc(col), 1.3))
    c.rect(cx - 8, cy - 13, 16, 1, "#2a2018"); c.rect(cx - 8, cy - 5, 16, 1, "#2a2018")
    c.ellipse(cx, cy - 17, 8, 3, shade(hexc(col), 1.4))


def bookshelf(c, x, y0, w, rows):
    c.rect(x, y0, w, rows * 15 + 3, "#4a3422"); c.rect(x + 1, y0 + 1, w - 2, rows * 15 + 1, "#2c1e14")
    for r in range(rows):
        y = y0 + 2 + r * 15
        c.rect(x + 1, y + 13, w - 2, 2, "#5a4128")
        bx = x + 2
        while bx < x + w - 3:
            bw = 2 + int(noise(bx, r + y0, 5) * 2); bh = 9 + int(noise(bx, r + y0, 6) * 4)
            col = ("#7a3fa0", "#a04a6a", "#3f6aa0", "#c0a040", "#4a8a6a", "#a06a3a")[int(noise(bx, r + y0, 9) * 6)]
            c.rect(bx, y + 13 - bh, bw, bh, col); c.rect(bx, y + 13 - bh, 1, bh, shade(hexc(col), 1.3))
            bx += bw + (1 if noise(bx, r, 4) > 0.8 else 0)


# ── the rooms ──────────────────────────────────────────────────────────────

def dorm(c, x0):
    banner(c, x0 + 100, 6, "#3a3a5e", "#a0a8d8", "diamond")
    c.rect(x0 + 22, 14, 28, 30, "#1a1830"); c.rect(x0 + 24, 16, 24, 26, "#2a3a6a"); c.rect(x0 + 35, 16, 2, 26, "#1a1830"); c.rect(x0 + 24, 28, 24, 2, "#1a1830")   # window
    c.ellipse(x0 + 30, 23, 3, 3, "#f0f0d0"); c.put(x0 + 42, 34, "#ffffff"); c.put(x0 + 28, 36, "#ffffff")
    c.rect(x0 + 140, 14, 22, 3, "#5a4128")
    for k in range(3):
        c.rect(x0 + 143 + k * 7, 17, 2, 6, "#8a6a3a"); c.rect(x0 + 142 + k * 7, 23, 4, 3, "#a09a8a")           # pegs and cloaks
    sconce(c, x0 + 100, 36)
    poly(c, [(x0 + 60, 112), (x0 + 142, 112), (x0 + 124, 140), (x0 + 78, 140)], "#5a2a38")                       # rug
    c.line(x0 + 60, 112, x0 + 142, 112, "#c8a040"); c.line(x0 + 78, 140, x0 + 124, 140, "#c8a040")
    for k, (bx, by) in enumerate(BED_CENTRES):
        bx += x0
        iso_box(c, bx, by, 24, 14, 5, "#6a4a30")
        iso_box(c, bx, by - 5, 22, 12, 3, "#d8d0b8", top="#e8e0cc")
        c.ellipse(bx - 8, by - 10, 5, 2.5, "#f4f0dc")
        iso_box(c, bx + 21, by + 3, 9, 9, 7, "#6a4a30")                                                           # little nightstand
        c.rect(bx + 20, by - 8, 2, 3, "#efe6c8"); c.put(bx + 20, by - 9, "#ffd060")
    iso_box(c, x0 + 188, 82, 14, 12, 10, "#7a5a38"); c.rect(x0 + 183, 66, 10, 2, "#c8a040")                       # a chest


def library(c, x0):
    bookshelf(c, x0 + 6, 8, 30, 3); bookshelf(c, x0 + 124, 8, 30, 3)
    banner(c, x0 + 85, 6, "#4a2f7a", "#c8a0f0", "diamond")
    c.rect(x0 + 44, 20, 28, 20, "#2a2030"); c.rect(x0 + 46, 22, 24, 16, "#6a8ac0"); c.rect(x0 + 57, 22, 2, 16, "#2a2030")     # a window
    sconce(c, x0 + 85, 36)
    iso_box(c, x0 + 88, 104, 34, 16, 12, "#6a4a30")                                                               # reading table
    c.rect(x0 + 78, 88, 8, 3, "#efe6c8"); c.rect(x0 + 86, 88, 8, 3, "#efe6c8"); c.rect(x0 + 78, 87, 16, 1, "#6a3fa0")  # open book
    c.rect(x0 + 96, 84, 5, 5, "#a04a6a"); c.rect(x0 + 96, 82, 5, 3, "#3f6aa0")                                   # stack of tomes
    c.rect(x0 + 72, 82, 2, 6, "#efe6c8"); c.put(x0 + 72, 81, "#ffd060")                                           # candle
    LIGHTS.append((x0 + 73, 82, 40, (255, 200, 110), 0.5))
    iso_box(c, x0 + 150, 112, 12, 12, 14, "#5a4128")                                                              # a lectern
    c.rect(x0 + 146, 94, 10, 3, "#efe6c8")
    for k in range(3):                                                                                           # scroll pile
        c.rect(x0 + 24 + k * 4, 118 - k, 14, 3, "#e8dcb0"); c.rect(x0 + 24 + k * 4, 118 - k, 2, 3, "#c0a060")


def alchemy(c, x0):
    for k in range(3):                                                                                            # potion shelves
        c.rect(x0 + 8, 12 + k * 16, 44, 3, "#5a4128")
        for q in range(6):
            col = ("#e0505a", "#5ab0f0", "#5af07a", "#e0c040", "#c070f0", "#f0a040")[(q + k * 2) % 6]
            c.rect(x0 + 11 + q * 7, 5 + k * 16 + 4, 4, 7 - q % 2, col); c.rect(x0 + 12 + q * 7, 4 + k * 16 + 4, 2, 2, "#d8d4c4")
    c.rect(x0 + 120, 8, 2, 22, "#5a4128")                                                                         # hanging herbs
    for k in range(5):
        c.rect(x0 + 108 + k * 8, 10, 2, 16, "#3f6b3a"); c.rect(x0 + 106 + k * 8, 24, 6, 3, "#4a8a3a")
    banner(c, x0 + 150, 6, "#1f5a3a", "#8af0a8", "diamond")
    sconce(c, x0 + 85, 36)
    iso_box(c, x0 + 28, 100, 30, 14, 10, "#5a4128")                                                               # workbench with flasks
    for k, col in enumerate(("#e0505a", "#5ab0f0", "#5af07a")):
        c.rect(x0 + 18 + k * 7, 85, 4, 5, col); c.rect(x0 + 19 + k * 7, 83, 2, 2, "#d8d4c4")
    barrel(c, x0 + 150, 96); barrel(c, x0 + 160, 104, "#4a3020")
    cx, cy = x0 + 95, 116                                                                                         # the big cauldron
    c.ellipse(cx, cy + 1, 28, 7, "#15121a")
    for dx in (-16, 14):
        c.rect(cx + dx, cy - 9, 3, 10, "#2a2630")
    c.ellipse(cx, cy - 25, 24, 18, "#2a2630"); c.ellipse(cx - 8, cy - 29, 11, 11, "#3a3644")
    c.ellipse(cx, cy - 40, 24, 7, "#4a4658"); c.ellipse(cx, cy - 40, 20, 5, "#1a2a20"); c.ellipse(cx, cy - 40, 17, 4, "#4ac060"); c.ellipse(cx - 4, cy - 41, 7, 1.5, "#a0ffb0")
    c.rect(cx - 29, cy - 32, 4, 3, "#4a4658"); c.rect(cx + 25, cy - 32, 4, 3, "#4a4658")
    LIGHTS.append((cx, cy - 40, 70, (90, 240, 120), 0.5)); LIGHTS.append((cx, cy - 4, 50, (255, 140, 40), 0.5))


def mannequin(c, cx, cy):
    iso_box(c, cx, cy, 12, 12, 3, "#5a4128")
    c.rect(cx - 1, cy - 30, 3, 28, "#6a4a30"); c.rect(cx - 10, cy - 26, 21, 3, "#6a4a30")
    c.ellipse(cx, cy - 18, 6, 9, "#c4a24a"); c.ellipse(cx - 2, cy - 20, 3, 5, "#e0c870"); c.rect(cx - 6, cy - 20, 12, 1, "#8a3a2a"); c.rect(cx - 6, cy - 14, 12, 1, "#8a3a2a")
    c.ellipse(cx, cy - 34, 4, 4, "#c4a24a")
    for d in (-1, 1):
        c.put(cx + d * 2, cy - 17, "#c8402e"); c.put(cx - d * 2, cy - 17 + d * 2, "#c8402e")


def training(c, x0):
    for k in range(3):                                                                                            # weapon racks on the wall
        rx = x0 + 12 + k * 28
        c.rect(rx, 18, 22, 3, "#5a4128"); c.rect(rx, 18, 3, 40, "#5a4128"); c.rect(rx + 19, 18, 3, 40, "#5a4128")
        for q in range(3):
            c.line(rx + 4 + q * 6, 22, rx + 4 + q * 6, 54, "#b0b0c0"); c.rect(rx + 3 + q * 6, 28, 3, 2, "#6a6a78")
    for k in range(2):
        sx = x0 + 106 + k * 28
        c.rect(sx, 14, 18, 22, "#a02a2a"); c.rect(sx, 14, 18, 2, "#c8ccd8"); c.rect(sx + 8, 14, 2, 22, "#c8ccd8"); c.rect(sx + 2, 34, 14, 2, "#c8ccd8")
    banner(c, x0 + 85, 6, "#7a1f1f", "#d8c068", "diamond")
    sconce(c, x0 + 85, 36)
    mannequin(c, x0 + 112, 104); mannequin(c, x0 + 146, 120)
    barrel(c, x0 + 160, 92)
    iso_box(c, x0 + 30, 126, 26, 10, 3, "#7a3a2a", top="#9a4a3a")                                                 # a sparring mat


def archery(c, x0):
    banner(c, x0 + 85, 6, "#2f5e2c", "#d8c068", "star")
    for k in range(2):                                                                                            # bows on the wall
        bx = x0 + 22 + k * 110
        c.line(bx, 14, bx + 4, 34, "#7a5a38"); c.line(bx + 4, 34, bx, 54, "#7a5a38"); c.line(bx, 14, bx, 54, "#e0e0e0")
    sconce(c, x0 + 85, 36)
    for k, (tx, ty) in enumerate(((150, 98), (160, 116), (146, 134))):                                           # target stands
        cx, cy = x0 + tx, ty
        c.line(cx, cy - 16, cx - 8, cy, "#5a4128"); c.line(cx, cy - 16, cx + 8, cy, "#5a4128"); c.line(cx, cy - 16, cx, cy, "#5a4128")
        c.ellipse(cx, cy - 26, 8, 15, "#caa75a"); c.ellipse(cx, cy - 26, 6.5, 12, "#f0e8d0"); c.ellipse(cx, cy - 26, 5, 9, "#c8402e")
        c.ellipse(cx, cy - 26, 3.2, 6, "#f0e8d0"); c.ellipse(cx, cy - 26, 1.6, 3, "#c8402e")
        c.line(cx - 9, cy - 28 + k, cx - 3, cy - 27 + k, "#8a6a40"); c.put(cx - 10, cy - 28 + k, "#c8402e")
    for k in range(3):                                                                                            # hay bales
        iso_box(c, x0 + 20 + k * 22, 88 + (k % 2) * 6, 16, 12, 9, "#c4a24a")
    for yy in (84, 104, 124):                                                                                     # lane markers
        c.rect(x0 + 40, yy, 90, 1, "#4a5a30")


def chapel(c, x0):
    wx = x0 + 85
    c.rect(wx - 14, 8, 28, 52, "#2a2838")
    for j in range(8, 60):
        for i in range(-12, 13):
            if j < 22 and (i * i) / 144 + ((22 - j) ** 2) / 196 > 1:
                continue
            col = ("#4a8ad0", "#e0b840", "#c8502e", "#5ab08a")[(abs(i) // 5 + j // 9) % 4]
            c.put(wx + i, j, shade(hexc(col), 0.85 + 0.2 * noise(i, j, 2)))
    c.rect(wx - 1, 8, 2, 52, "#2a2838"); c.rect(wx - 12, 34, 24, 2, "#2a2838")
    LIGHTS.append((wx, 70, 70, (170, 200, 255), 0.5))
    banner(c, x0 + 22, 6, "#e8e0d0", "#d8a830", "cross"); banner(c, x0 + 148, 6, "#e8e0d0", "#d8a830", "cross")
    poly(c, [(x0 + 70, WALL_B), (x0 + 100, WALL_B), (x0 + 128, H), (x0 + 42, H)], "#7a2530")                      # red runner
    c.line(x0 + 70, WALL_B, x0 + 42, H, "#c8a040"); c.line(x0 + 100, WALL_B, x0 + 128, H, "#c8a040")
    iso_box(c, x0 + 85, 84, 36, 14, 14, "#8a8898", top="#b0aebe")                                                 # altar
    c.rect(x0 + 76, 54, 3, 8, "#e8e0d0"); c.rect(x0 + 92, 54, 3, 8, "#e8e0d0"); c.rect(x0 + 76, 52, 3, 2, "#ffd060"); c.rect(x0 + 92, 52, 3, 2, "#ffd060")
    c.rect(x0 + 84, 54, 3, 12, "#e8c860"); c.rect(x0 + 81, 58, 9, 3, "#e8c860")
    LIGHTS.append((x0 + 77, 52, 28, (255, 200, 90), 0.5)); LIGHTS.append((x0 + 93, 52, 28, (255, 200, 90), 0.5))
    for yy in (104, 124):
        for xx in (34, 138):
            iso_box(c, x0 + xx, yy, 30, 6, 5, "#5a4128"); iso_box(c, x0 + xx - 3, yy - 3, 30, 2, 13, "#6a4a30")


def den(c, x0):
    for k, (bx, by, hh) in enumerate(((26, 96, 16), (44, 104, 16), (35, 96, 16))):
        iso_box(c, x0 + bx, by - (16 if k == 2 else 0), 14, 14, hh, "#6a4a2a")
    barrel(c, x0 + 148, 94); barrel(c, x0 + 160, 102); barrel(c, x0 + 140, 106)
    for k in range(4):                                                                                            # wanted posters
        c.rect(x0 + 66 + k * 20, 14 + (k % 2) * 6, 13, 17, "#d8c898"); c.rect(x0 + 69 + k * 20, 19 + (k % 2) * 6, 7, 6, "#6a5a3a"); c.rect(x0 + 68 + k * 20, 27 + (k % 2) * 6, 9, 1, "#6a5a3a")
    for k in range(3):                                                                                            # gold piles
        gx = x0 + 70 + k * 22; gy = 112 + (k % 2) * 8
        c.ellipse(gx, gy, 10, 4, "#e0b030"); c.ellipse(gx - 1, gy - 2, 7, 2.5, "#f8d860")
        for q in range(4):
            c.put(gx - 5 + q * 3, gy - 3 + (q % 2), "#fff0a0")
    iso_box(c, x0 + 118, 130, 26, 12, 9, "#5a4128")                                                               # card table and dice
    c.rect(x0 + 112, 118, 3, 3, "#ffffff"); c.rect(x0 + 118, 119, 3, 3, "#ffffff")
    c.rect(x0 + 100, 8, 2, 18, "#5a4a30"); c.rect(x0 + 96, 26, 10, 11, "#4aa04a"); c.rect(x0 + 98, 28, 6, 7, "#b0f0a0")
    LIGHTS.append((x0 + 101, 32, 56, (90, 230, 110), 0.5))
    banner(c, x0 + 148, 6, "#1c2a3a", "#6ba0d4", "diamond")


def post(c, x0):
    gx = x0 + 65
    c.rect(gx - 31, 4, 62, 62, "#2f2d3b"); c.rect(gx - 31, 4, 3, 62, "#4a4760")
    for j in range(4, 66):
        for i in range(-25, 26):
            if j < 22 and (i * i) / 625 + ((22 - j) ** 2) / 324 > 1:
                continue
            c.put(gx + i, j, "#2a0e0a" if j < 64 else "#3a1a12")
    for k in range(7):
        c.rect(gx - 21 + k * 7, 10, 2, 30, "#6a6a78")
    c.rect(gx - 24, 16, 48, 2, "#5a5a68"); c.rect(gx - 24, 28, 48, 2, "#5a5a68")
    LIGHTS.append((gx, 56, 60, (255, 90, 30), 0.6))
    sconce(c, x0 + 22, 36); sconce(c, x0 + 108, 36)
    poly(c, [(gx - 12, WALL_B), (gx + 12, WALL_B), (gx + 40, H), (gx - 40, H)], "#6a2030")
    c.line(gx - 12, WALL_B, gx - 40, H, "#c8a040"); c.line(gx + 12, WALL_B, gx + 40, H, "#c8a040")
    iso_box(c, x0 + 12, 118, 12, 12, 12, "#5a5868"); iso_box(c, x0 + 122, 118, 12, 12, 12, "#5a5868")


def lair(c, x0):
    for y in range(0, WALL_B):
        for x in range(x0, W):
            n = noise(x // 3, y // 3, 21) * 0.5 + noise(x // 7, y // 5, 22) * 0.5
            col = shade(hexc("#3a2f40"), 0.55 + 0.7 * n)
            if noise(x, y, 23) > 0.96:
                col = shade(col, 1.3)
            c.put(x, y, col)
    c.rect(x0, WALL_B - 3, W - x0, 3, "#1c1620")
    draw_floor(c, x0, W, "#3a3040", "#32283a")
    for k in range(18):                                                                                           # stalactites
        sx = x0 + 10 + int(noise(k, 1, 41) * (W - x0 - 20)); hh = 6 + int(noise(k, 2, 41) * 16)
        for r in range(hh):
            half = max(0, int((hh - r) / 5))
            c.rect(sx - half, r, half * 2 + 1, 1, shade(hexc("#2a2230"), 0.8 + 0.3 * noise(sx, r, 4)))
    for k in range(10):                                                                                           # lava cracks
        x = x0 + 14 + int(noise(k, 5, 43) * (W - x0 - 60)); y = WALL_B + 8 + int(noise(k, 6, 43) * 60)
        for step in range(14 + int(noise(k, 7, 43) * 12)):
            c.put(x, y, "#ff5a1a"); c.put(x + 1, y, "#ffb43a")
            x += 1 if noise(k, step, 44) > 0.4 else 2
            y += int(noise(k, step, 45) * 3) - 1
    for k in range(26):                                                                                           # the hoard
        gx = x0 + 290 + int(noise(k, 1, 51) * 140); gy = 90 + int(noise(k, 2, 51) * 24)
        c.ellipse(gx, gy, 12 + noise(k, 3, 51) * 6, 4 + noise(k, 4, 51) * 2, "#d09a20")
        c.ellipse(gx - 1, gy - 2, 8, 2.5, "#f0cc50")
    for k in range(40):
        c.put(x0 + 290 + int(noise(k, 8, 52) * 150), 82 + int(noise(k, 9, 52) * 32), "#fff4b0")
    c.rect(x0 + 380, 74, 8, 3, "#e8c040"); c.rect(x0 + 380, 71, 2, 3, "#e8c040"); c.rect(x0 + 384, 70, 2, 4, "#e8c040"); c.rect(x0 + 387, 71, 2, 3, "#e8c040")
    for bx, by in ((x0 + 40, 126), (x0 + 190, 136), (x0 + 270, 120)):
        c.rect(bx, by, 9, 2, "#d8d4c4"); c.rect(bx - 1, by - 1, 2, 4, "#d8d4c4"); c.rect(bx + 8, by - 1, 2, 4, "#d8d4c4")
    for bx, by in ((x0 + 90, 112), (x0 + 230, 124)):
        c.ellipse(bx, by, 5, 4, "#e8e4d4"); c.rect(bx - 3, by - 1, 2, 2, "#14110f"); c.rect(bx + 1, by - 1, 2, 2, "#14110f")
    for k in range(3):
        for j in range(0, 36, 3):
            c.rect(x0 + 150 + k * 90, j, 2, 2, "#6a6a78")
    sconce(c, x0 + 110, 36); sconce(c, x0 + 240, 36)
    LIGHTS.append((x0 + 360, 100, 110, (255, 110, 30), 0.8))


def apply_lights(c):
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
            if y < 12:
                k *= 0.55 + 0.45 * (y / 12)
            if y > 112:
                k *= 1.0 - (y - 112) / 38 * 0.35
            ex = min(abs(x - e) for e in EDGES)
            if ex < 5:
                k *= 0.8 + ex * 0.04
            c.p[y][x] = shade(p, k * 0.8)


PAL = {  # wall, floor, floor alt
    "dorm": ("#4a3c44", "#6a4e36", "#5e4430"), "library": ("#3e3a50", "#5a4630", "#4e3c28"), "alchemy": ("#34404a", "#3e5048", "#364640"),
    "training": ("#4a4440", "#8a7650", "#7a6644"), "archery": ("#3a4a40", "#6a5a3a", "#5e5034"), "chapel": ("#4a4a62", "#8a8a9a", "#7a7a8c"),
    "den": ("#2e2c3c", "#3a3448", "#322c40"), "post": ("#3b3a4c", "#5a5868", "#4e4c5c"),
}


def build_world():
    LIGHTS.clear()
    c = Canvas(W, H)
    dress = dict(dorm=dorm, library=library, alchemy=alchemy, training=training, archery=archery, chapel=chapel, den=den, post=post)
    for key, x0, x1 in ROOMS:
        if key == "lair":
            continue
        wall, fl, alt = PAL[key]
        draw_wall(c, x0, x1, wall); draw_floor(c, x0, x1, fl, alt)
    lair(c, ROOMS[-1][1])
    for key, x0, x1 in ROOMS:
        if key != "lair":
            dress[key](c, x0)
    for n, e in enumerate(EDGES[1:-1]):                                                                          # divider walls, alternately leaning each way
        if n % 2:
            iso_box(c, e + 2, WALL_B + 1, 34, 4, 54, "#4a4860")
        else:
            iso_box(c, e - 2, WALL_B + 1, 4, 34, 54, "#4a4860")
        cobweb(c, e + 9, 6, 1)
    c.rect(0, 0, 6, WALL_B + 6, "#1c1a24"); c.rect(W - 6, 0, 6, WALL_B + 6, "#1c1a24")
    for k in range(30):                                                                                          # damp patches
        x = int(noise(k, 1, 77) * 1350); y = 80 + int(noise(k, 2, 77) * 60)
        c.ellipse(x, y, 4 + noise(k, 3, 77) * 5, 1.5, "#3a4a52")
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
    if pose == "sleep":                                    # lying in bed under a blanket, head on the left
        br = 1 if frame == 1 else 0
        c.rect(1, 15, 6, 6, skin); c.rect(1, 14, 6, 2, hair); c.rect(1, 14, 2, 5, hair); c.rect(4, 17, 2, 1, dark)
        if cls == "mage":
            c.rect(0, 13, 7, 2, hat); c.rect(1, 11, 4, 2, hat)
        elif cls in ("fighter", "artificer", "rogue", "ranger"):
            c.rect(1, 13, 6, 2, hat)
        elif cls == "cleric":
            c.rect(1, 13, 6, 2, trim)
        blank = shade(trim, 0.75)
        c.rect(6, 16 - br, 10, 5 + br, blank); c.rect(6, 16 - br, 10, 1, trim); c.rect(6, 18 - br, 10, 1, shade(blank, 0.8))
        c.rect(14, 18, 2, 3, boots)
        return c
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
                ("sleep_a", "sleep", 0, 1), ("sleep_b", "sleep", 1, 1),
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


def draw_dragon(mode):
    """Ashmaw, the boss of the lair. 70x34 art px (x4); faces left. Modes: a (jaws shut), b (breathing fire), sleep, hit."""
    if mode == "hit":
        a = draw_dragon("a")
        for y in range(a.h):
            for x in range(a.w):
                if a.p[y][x]:
                    a.p[y][x] = mix(a.p[y][x], (255, 255, 255), 0.75)
        return a
    c = Canvas(70, 34)
    ox = 12
    main, dark, light, belly, horn = "#8a2a2a", "#5a1a1a", "#b8483a", "#e0b060", "#e8e0c8"
    sleep = mode == "sleep"
    for k in range(9):                                       # tail
        c.ellipse(ox + 50 + k * 1.2, 26 - k * 1.4 - (0 if sleep else 0), 4 - k * 0.3, 3 - k * 0.2, main)
    c.rect(ox + 56, 12, 3, 3, horn)
    if not sleep:                                            # wing
        for t in range(0, 31):
            c.line(ox + 34, 15, ox + 18 + t, 1 + (3 if t > 15 else 0), dark)
        for px, py in ((18, 1), (29, 1), (36, 4), (45, 8)):
            c.line(ox + 34, 15, ox + px + 3, py + 1, light)
    else:
        c.ellipse(ox + 36, 17, 14, 5, dark)
    c.ellipse(ox + 36, 22, 15, 8, main)                      # body
    c.ellipse(ox + 33, 26, 10, 4, belly)
    for k in range(8):                                       # back spikes
        c.rect(ox + 24 + k * 3, 13 - (1 if k % 2 else 0), 2, 3, horn)
    c.rect(ox + 22, 27, 4, 6, dark); c.rect(ox + 21, 32, 6, 2, horn)       # legs
    c.rect(ox + 42, 27, 4, 6, dark); c.rect(ox + 41, 32, 6, 2, horn)
    if sleep:
        c.ellipse(ox + 14, 25, 9, 6, main); c.rect(ox + 5, 27, 8, 4, main)   # head resting on the ground
        c.rect(ox + 11, 24, 5, 1, "#14110f"); c.rect(ox + 6, 25, 2, 1, dark)
        c.rect(ox + 17, 18, 2, 5, horn); c.rect(ox + 20, 19, 2, 4, horn)
        return c
    c.ellipse(ox + 24, 16, 6, 9, main)                       # neck
    c.ellipse(ox + 14, 9, 8, 5, main)                        # head
    c.rect(ox + 3, 8, 8, 5, main)                            # snout
    c.rect(ox + 3, 8, 8, 1, light)
    c.put(ox + 4, 9, "#14110f")                              # nostril
    c.rect(ox + 12, 6, 3, 2, "#ffe040"); c.put(ox + 13, 6, "#14110f")        # eye
    c.line(ox + 17, 4, ox + 22, -1, horn); c.line(ox + 15, 4, ox + 18, -1, horn)
    if mode == "b":
        c.rect(ox + 3, 13, 9, 2, dark)                       # jaw open
        for n in range(11):
            h = 2 + n // 2
            c.rect(ox - n, 12 - h // 2 + (n % 2), 2, h, "#ff8a1a" if n % 3 else "#ffd040")
        for n in range(6):
            c.rect(ox - 1 - n, 12, 1, 1, "#fff4b0")
    else:
        c.rect(ox + 3, 12, 8, 1, dark)
        for n in range(3):
            c.put(ox + 4 + n * 2, 13, horn)
    return c


def build_boss_props():
    for mode in ("a", "b", "hit"):
        draw_dragon(mode).png(os.path.join(OUT, "mobs", f"dragon_{mode}.png"), 4)
    pal = {"k": "#2a2630", "s": "#5a566a", "g": "#5af07a", "l": "#c0ffd0", "f": "#ff7a1a", "o": "#ffd040",
           "p": "#6a3fa0", "c": "#efe6c8", "t": "#8a7a5a", "w": "#7a5a38", "r": "#8a3a2a", "h": "#c4a24a"}
    cauldron = lambda b: ["................", ".l..l..l........" if b else "..l...l...l.....", "..kkkkkkkkkkkk..", ".ksggggglgggksk.", "..kkkkkkkkkkkk..",
                          "..kssskkkkkkkk..", "..kskkkkkkkkkk..", "...kkkkkkkkkk...", "....kk....kk....",
                          "..fofofofofofo..", "...ofoofoofoo..."][:11]
    for name, b in (("cauldron_a", False), ("cauldron_b", True)):
        cv = Canvas(16, 11); cv.ascii(0, 0, [(r + "." * 16)[:16] for r in cauldron(b)], pal); cv.png(os.path.join(OUT, "props", name + ".png"), 3)
    tome = ["pppppppppppppp", "pcctttcpctttcp", "pccccccpcccccp", "pcctttcpctttcp", "pppppppppppppp"]
    cv = Canvas(14, 5); cv.ascii(0, 0, tome, pal); cv.png(os.path.join(OUT, "props", "tome.png"), 3)
    dummy = ["...hhhh...", "..hhhhhh..", "..hhhhhh..", "...hhhh...", "wwwwwwwwww", ".hhrrrrhh.", ".hhhhhhhh.", ".hhrrrrhh.", "..hhhhhh..",
             "....ww....", "....ww....", "....ww....", "....ww....", "..wwwwww.."]
    cv = Canvas(10, 14); cv.ascii(0, 0, dummy, pal); cv.png(os.path.join(OUT, "props", "dummy.png"), 3)
    for name, facing, frame in (("a", 1, 0), ("b", 1, 1), ("la", -1, 0), ("lb", -1, 1)):    # the two gate guards: not heroes, blue tabards and spears
        g = draw_hero("fighter", 0, "idle", frame, 1)
        for y in range(g.h):
            for x in range(g.w):
                if g.p[y][x] == hexc(CLS["fighter"]["main"]):
                    g.p[y][x] = hexc("#2f4a8a")
        g.rect(13, 0, 1, 22, "#7a5a38"); g.rect(12, 0, 3, 2, "#c8ccd8"); g.put(13, 0, "#ffffff")
        g.rect(7, 12 + frame, 2, 4, "#c8a040")
        if facing < 0:
            g.p = [row[::-1] for row in g.p]
        g.png(os.path.join(OUT, "props", f"guard_{name}.png"), 3)


if __name__ == "__main__":
    build_props(); build_boss_props(); build_mobs(); build_heroes(); build_world()
    n = sum(len(f) for _, _, f in os.walk(OUT))
    print(f"wrote {n} files to {os.path.normpath(OUT)}")

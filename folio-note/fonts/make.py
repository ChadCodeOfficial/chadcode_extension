"""Folio Note's peach as one glyph of a font: python make.py folio.ttf

Drawn over public/app-icon.png (256 x 256, y down), in one color: what is
drawn dark on the icon (eyes, smile, the note's lines) is cut out."""
import sys, math
from shapely.geometry import Polygon, Point, LineString, box
from shapely import affinity
from shapely.ops import unary_union

def curve(start, *cubics, steps=24):
    pts, p = [start], start
    for a, b, c in cubics:
        for i in range(1, steps + 1):
            t = i / steps; u = 1 - t
            pts.append(tuple(u**3*p[k] + 3*u*u*t*a[k] + 3*u*t*t*b[k] + t**3*c[k] for k in (0, 1)))
        p = c
    return Polygon(pts).buffer(0)

body = curve((122, 74), ((100, 56), (48, 62), (49, 118)), ((50, 170), (92, 210), (124, 211)), ((160, 211), (199, 168), (199, 116)), ((199, 62), (146, 56), (122, 74)))
stem = LineString([(121, 70), (122, 56), (127, 44), (133, 36)]).buffer(6, cap_style=1)
leaf = curve((130, 68), ((134, 44), (156, 36), (188, 38)), ((182, 62), (156, 74), (130, 68)))
eyes = [Point(98, 128).buffer(11), Point(151, 128).buffer(11)]
smile = LineString([(110 + 28*i/16, 142 + 9*math.sin(math.pi*i/16)) for i in range(17)]).buffer(4.2)
note = affinity.rotate(box(152, 154, 220, 218).buffer(-7).buffer(7), 8, origin=(186, 186))
lines = [affinity.rotate(LineString([(166, y), (x, y)]).buffer(4.6), 8, origin=(186, 186)) for y, x in ((174, 190), (190, 207))]

gap = lambda shape, by: shape.buffer(by)
peach = unary_union([body.difference(gap(leaf, 6)), stem.difference(gap(leaf, 4)), leaf])
peach = peach.difference(unary_union(eyes + [smile])).difference(gap(note, 9))
shape = unary_union([peach, note.difference(unary_union(lines))]).simplify(0.35)
parts = [g for g in getattr(shape, "geoms", [shape]) if g.area > 20]

def font(out):
    from fontTools.fontBuilder import FontBuilder
    from fontTools.pens.ttGlyphPen import TTGlyphPen
    x0, y0 = min(p.bounds[0] for p in parts), min(p.bounds[1] for p in parts)
    x1, y1 = max(p.bounds[2] for p in parts), max(p.bounds[3] for p in parts)
    k = 900 / max(x1 - x0, y1 - y0); dx = (1000 - k*(x1 - x0))/2; dy = (1000 - k*(y1 - y0))/2
    at = lambda p: (round(dx + k*(p[0] - x0)), round(1000 - dy - k*(p[1] - y0)) - 200)
    pen = TTGlyphPen(None)
    def ring(coords, clockwise):
        pts = [at(p) for p in list(coords)[:-1]]
        area = sum(a[0]*b[1] - b[0]*a[1] for a, b in zip(pts, pts[1:] + pts[:1]))
        if (area < 0) != clockwise: pts.reverse()
        pen.moveTo(pts[0]); [pen.lineTo(p) for p in pts[1:]]; pen.closePath()
    for p in parts:
        ring(p.exterior.coords, True)
        for hole in p.interiors: ring(hole.coords, False)
    empty = TTGlyphPen(None).glyph()
    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder([".notdef", "folio"]); fb.setupCharacterMap({0xE001: "folio"})
    fb.setupGlyf({".notdef": empty, "folio": pen.glyph()})
    fb.setupHorizontalMetrics({".notdef": (1000, 0), "folio": (1000, 0)})
    fb.setupHorizontalHeader(ascent=800, descent=-200)
    fb.setupNameTable({"familyName": "Folio Note Icons", "styleName": "Regular"})
    fb.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200); fb.setupPost()
    fb.font["head"].created = fb.font["head"].modified = 0; fb.font.recalcTimestamp = False
    fb.save(out)

font(sys.argv[1])

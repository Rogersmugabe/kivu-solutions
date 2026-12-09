"""Draws the three KIVU PLATINUM SOLUTIONS Ltd logo options as SVG files (run: python make_logos.py)."""
from pathlib import Path

OUT = Path(__file__).parent
NAVY, NAVY_DARK, BLUE, SLATE = '#14213d', '#0b1426', '#2554e8', '#5b6b82'
FONT = "font-family=\"'Segoe UI', 'Inter', 'Helvetica Neue', Arial, sans-serif\""

PLATINUM = '''<linearGradient id="plat" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ffffff"/><stop offset="0.45" stop-color="#dfe4ec"/>
      <stop offset="0.7" stop-color="#b9c2cf"/><stop offset="1" stop-color="#eef1f5"/></linearGradient>'''

# The bold K of the current logo, drawn as shapes so it looks the same everywhere.
K_BAR = 'M255 135h36v110h-36z'
K_LEG = 'M291 182L362 245H318L291 221Z'
K_ARM = 'M291 168L320 135H362L291 212Z'
# Option 1: the upper arm is a rising arrow (growth: stock and money going up).
ARROW = 'M291 212L351.1 151.9L359 159.8L361.8 120.2L322.2 123L330.1 130.9L270 191Z'
# The classic K as one outline (no seams where the strokes meet).
K_WHOLE = 'M255 135H291V168L320 135H362L306.2 195.5L362 245H318L291 221V245H255Z'


def name_block(y: int, kivu_fill: str = NAVY, sub_fill: str = SLATE, rule: str | None = None) -> str:
    """'KIVU PLATINUM SOLUTIONS Ltd' under the mark: KIVU large, the rest letter-spaced below."""
    line = f'<rect x="250" y="{y + 14}" width="100" height="3" rx="1.5" fill="{rule}"/>' if rule else ''
    return f'''<text x="300" y="{y}" text-anchor="middle" {FONT} font-size="62" font-weight="800" letter-spacing="12" fill="{kivu_fill}">KIVU</text>
  {line}
  <text x="300" y="{y + 50}" text-anchor="middle" {FONT} font-size="21" font-weight="600" letter-spacing="5" fill="{sub_fill}">PLATINUM SOLUTIONS <tspan letter-spacing="1">Ltd</tspan></text>'''


def svg(body: str, defs: str = '') -> str:
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 480" width="600" height="480">
  <title>KIVU PLATINUM SOLUTIONS Ltd</title>
  <defs>{defs}</defs>
  {body}
</svg>
'''


# 1 — Platinum tile: the current navy tile and bold K, now in platinum with a blue rising arrow.
option1 = svg(f'''<rect x="200" y="90" width="200" height="200" rx="46" fill="url(#tile)"/>
  <rect x="203" y="93" width="194" height="194" rx="43" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="2"/>
  <g transform="translate(300 192) scale(1.05) translate(-308.5 -182.5)">
    <path d="{K_LEG}" fill="url(#plat)"/><path d="{ARROW}" fill="{BLUE}"/><path d="{K_BAR}" fill="url(#plat)"/>
  </g>
  {name_block(384, rule=BLUE)}''', defs=f'''{PLATINUM}
    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22325a"/><stop offset="1" stop-color="{NAVY_DARK}"/></linearGradient>''')

# 2 — Lake Kivu: a round navy badge, the K standing above the waves of Lake Kivu.
option2 = svg(f'''<circle cx="300" cy="190" r="100" fill="{NAVY}"/>
  <g clip-path="url(#disc)">
    <path d="M190 252 Q215 240 240 252 T290 252 T340 252 T390 252 T440 252 V300 H190Z" fill="#1d4fd8" opacity="0.9"/>
    <path d="M180 268 Q205 256 230 268 T280 268 T330 268 T380 268 T430 268 V300 H180Z" fill="#3b82f6"/>
    <path d="M190 284 Q215 272 240 284 T290 284 T340 284 T390 284 T440 284 V300 H190Z" fill="#7cc4ff"/>
  </g>
  <g transform="translate(300 176) scale(0.8) translate(-308 -190)">
    <path d="{K_WHOLE}" fill="#ffffff"/>
  </g>
  <circle cx="300" cy="190" r="100" fill="none" stroke="url(#plat)" stroke-width="5"/>
  {name_block(384, sub_fill=BLUE)}''', defs=f'''{PLATINUM}
    <clipPath id="disc"><circle cx="300" cy="190" r="100"/></clipPath>''')

# 3 — Platinum gem: a faceted hexagon (platinum, something of value) with the navy K cut into it.
hexagon = [(300, 80), (395.3, 135), (395.3, 245), (300, 300), (204.7, 245), (204.7, 135)]
shades = ['#f4f6f9', '#d5dbe4', '#aab4c3', '#c7cfda', '#e6eaf0', '#bcc5d2']
facets = '\n  '.join(
    f'<path d="M300 190L{a[0]} {a[1]}L{b[0]} {b[1]}Z" fill="{shades[i]}"/>'
    for i, (a, b) in enumerate(zip(hexagon, hexagon[1:] + hexagon[:1])))
outline = ' '.join(f'{x} {y}' for x, y in hexagon)
option3 = svg(f'''{facets}
  <polygon points="{outline}" fill="none" stroke="{NAVY}" stroke-width="7" stroke-linejoin="round"/>
  <g transform="translate(302 190) scale(0.92) translate(-308 -190)">
    <path d="{K_BAR}" fill="{NAVY}"/><path d="{K_ARM}" fill="{BLUE}"/><path d="{K_LEG}" fill="{NAVY}"/>
  </g>
  {name_block(384, rule='#aab4c3')}''')

for n, s in ((1, option1), (2, option2), (3, option3)):
    (OUT / f'kivu-logo-option-{n}.svg').write_text(s, encoding='utf-8')
print('written')

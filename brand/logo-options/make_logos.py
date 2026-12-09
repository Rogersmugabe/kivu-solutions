"""Draws three new logo options for KIVU PLATINUM SOLUTIONS Ltd as SVG (600 x 480).

All three keep the idea of today's logo, a bold K in navy, and tell a different story with it:
1. Receipt: the K printed on a till receipt (sales).
2. Growth: the K's arm is a rising bar chart (stock and money growing).
3. Connected: the K drawn as a network of points (everything linked: tills, stock, staff).
"""
from pathlib import Path

OUT = Path(__file__).parent
NAVY, NAVY_DARK, BLUE, SKY, SLATE = '#14213d', '#0b1426', '#2554e8', '#5b8cff', '#5b6b82'
DEFS = f'''<defs>
  <linearGradient id="plat" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#f8fafc"/><stop offset=".5" stop-color="#b9c3d1"/><stop offset="1" stop-color="#e6ebf2"/>
  </linearGradient>
  <linearGradient id="navy" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#22305a"/><stop offset="1" stop-color="{NAVY_DARK}"/>
  </linearGradient>
  <linearGradient id="blue" x1="0" y1="1" x2="0" y2="0">
    <stop offset="0" stop-color="{BLUE}"/><stop offset="1" stop-color="{SKY}"/>
  </linearGradient>
</defs>'''


def name_block(family: str, kivu_weight: int, kivu_spacing: int, sub_color: str, sub_weight: int = 600, rule: str = '', sub_family: str = '') -> str:
    rule_svg = f'<rect x="270" y="372" width="60" height="4" rx="2" fill="{rule}"/>' if rule else ''
    return f'''<text x="300" y="356" text-anchor="middle" font-family="{family}" font-size="62" font-weight="{kivu_weight}"
    letter-spacing="{kivu_spacing}" fill="{NAVY}">KIVU</text>
  {rule_svg}
  <text x="300" y="408" text-anchor="middle" font-family="{sub_family or family}" font-size="21" font-weight="{sub_weight}"
    letter-spacing="5" fill="{sub_color}">PLATINUM SOLUTIONS Ltd</text>'''


def svg(body: str) -> str:
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 480" width="600" height="480">
{DEFS}
<rect width="600" height="480" fill="#ffffff"/>
{body}
</svg>
'''


SANS = "'Segoe UI', Inter, Arial, sans-serif"
K_WHOLE = 'M255 135H291V168L320 135H362L306.2 195.5L362 245H318L291 221V245H255Z'

# 1. Receipt: a navy till receipt with a torn (zig-zag) bottom edge, the white K printed on it,
#    and two platinum "total" lines under the K.
teeth = ''.join(f'L{375 - 7.5 - 15 * i} 255L{375 - 15 * (i + 1)} 265' for i in range(10))
receipt = f'M233 85H367A8 8 0 0 1 375 93V265{teeth}V93A8 8 0 0 1 233 85Z'
opt1 = svg(f'''<path d="{receipt}" fill="url(#navy)"/>
  <g transform="translate(300 160) scale(.74) translate(-308.5 -190)"><path d="{K_WHOLE}" fill="#ffffff"/></g>
  <rect x="252" y="219" width="96" height="5" rx="2.5" fill="url(#plat)"/>
  <rect x="252" y="232" width="58" height="5" rx="2.5" fill="url(#plat)" opacity=".7"/>
  <circle cx="340" cy="234.5" r="4.5" fill="{SKY}"/>
  {name_block("'Segoe UI Black', 'Arial Black', " + SANS, 900, 10, SLATE, rule=BLUE, sub_family=SANS)}''')

# 2. Growth: navy stem, the arm is three blue bars rising to the upper right, the leg is platinum.
opt2 = svg(f'''<rect x="238" y="100" width="34" height="150" rx="4" fill="url(#navy)"/>
  <rect x="278" y="156" width="22" height="26" rx="3" fill="url(#blue)"/>
  <rect x="306" y="128" width="22" height="54" rx="3" fill="url(#blue)"/>
  <rect x="334" y="100" width="22" height="82" rx="3" fill="url(#blue)"/>
  <path d="M272 188H304L358 250H322L272 194Z" fill="url(#navy)"/>
  {name_block(SANS, 700, 14, BLUE, 600)}''')

# 3. Connected: the K drawn as lines joining points; the joint in the middle is blue.
pts = [(262, 102), (262, 254), (344, 102), (344, 254)]
nodes = ''.join(f'<circle cx="{x}" cy="{y}" r="15" fill="#ffffff" stroke="{NAVY}" stroke-width="9"/>' for x, y in pts)
opt3 = svg(f'''<g stroke="{NAVY}" stroke-width="16" stroke-linecap="round" fill="none">
    <path d="M262 102V254"/><path d="M262 178L344 102"/><path d="M286 156L344 254"/>
  </g>
  {nodes}
  <circle cx="262" cy="178" r="13" fill="{BLUE}" stroke="#ffffff" stroke-width="4"/>
  {name_block(SANS, 400, 18, NAVY, 600, rule=BLUE)}''')

for i, s in enumerate((opt1, opt2, opt3), 1):
    (OUT / f'kivu-logo-option-{i}.svg').write_text(s, encoding='utf-8')
print('written')

# The chosen logo (option 1, Receipt): the symbol on its own, for the app, favicon and icons.
ROOT = OUT.parent.parent
symbol = f'''<path d="{receipt}" fill="url(#navy)"/>
  <g transform="translate(300 160) scale(.74) translate(-308.5 -190)"><path d="{K_WHOLE}" fill="#ffffff"/></g>
  <rect x="252" y="219" width="96" height="5" rx="2.5" fill="url(#plat)"/>
  <rect x="252" y="232" width="58" height="5" rx="2.5" fill="url(#plat)" opacity=".7"/>
  <circle cx="340" cy="234.5" r="4.5" fill="{SKY}"/>'''
mark = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="210 80 180 190" width="180" height="190">
{DEFS}
{symbol}
</svg>
'''
# App icon: the symbol centred on white, inside the maskable safe zone (the middle 80%).
icon = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
{DEFS}
<rect width="512" height="512" fill="#ffffff"/>
<g transform="translate(256 256) scale(1.6) translate(-300 -175)">{symbol}</g>
</svg>
'''
(OUT.parent / 'kivu-mark.svg').write_text(mark, encoding='utf-8')
(OUT.parent / 'kivu-logo.svg').write_text(opt1, encoding='utf-8')
(OUT.parent / 'kivu-icon.svg').write_text(icon, encoding='utf-8')
(ROOT / 'public' / 'icons' / 'kivu-mark.svg').write_text(mark, encoding='utf-8')
print('chosen logo written')

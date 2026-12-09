"""Builds choose-a-logo.html: the three options side by side, large, as an app icon and on dark (run after make_logos.py)."""
import base64
import re
from pathlib import Path

OUT = Path(__file__).parent
OPTIONS = [
    ('Option 1', 'Receipt', 'The bold K printed on a navy till receipt, with a torn edge and the total lines below it. '
     'Says straight away: sales and receipts.'),
    ('Option 2', 'Growth', "The K's arm is a blue bar chart rising to the right: stock and money growing. "
     'Simple, strong and easy to recognise small.'),
    ('Option 3', 'Connected', 'The K drawn as points joined by lines, like a network: tills, stock and staff all linked. '
     'Light, modern and technical.'),
]


def data_uri(svg: str) -> str:
    return 'data:image/svg+xml;base64,' + base64.b64encode(svg.encode('utf-8')).decode()


def mark_only(svg: str) -> str:
    """The symbol without the name: the same drawing, framed on the mark."""
    return re.sub(r'viewBox="[^"]+" width="600" height="480"', 'viewBox="185 75 230 230" width="230" height="230"', svg)


cards = []
for i, (label, name, about) in enumerate(OPTIONS, 1):
    svg = (OUT / f'kivu-logo-option-{i}.svg').read_text(encoding='utf-8')
    full, mark = data_uri(svg), data_uri(mark_only(svg))
    cards.append(f'''<article class="card">
  <p class="label">{label} · {name}</p>
  <img class="hero" src="{full}" alt="{label}: {name}">
  <div class="uses">
    <figure><div class="icon"><img src="{mark}" alt=""></div><figcaption>App icon</figcaption></figure>
    <figure><div class="small"><img src="{mark}" alt=""><img src="{mark}" alt=""></div><figcaption>Small sizes</figcaption></figure>
    <figure><div class="dark"><img src="{mark}" alt=""><span>KIVU</span></div><figcaption>On a dark screen</figcaption></figure>
  </div>
  <p class="about">{about}</p>
</article>''')

html = f'''<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>KIVU PLATINUM SOLUTIONS Ltd · choose a logo</title>
<style>
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; background: #f4f6f9; color: #14213d; font-family: 'Segoe UI', Inter, Arial, sans-serif; }}
  header {{ max-width: 1180px; margin: 0 auto; padding: 40px 24px 8px; }}
  h1 {{ margin: 0 0 6px; font-size: 26px; letter-spacing: -0.01em; }}
  header p {{ margin: 0; color: #5b6b82; font-size: 15px; }}
  main {{ max-width: 1180px; margin: 0 auto; padding: 24px; display: grid; gap: 20px; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); }}
  .card {{ background: #fff; border: 1px solid #e3e7ee; border-radius: 18px; padding: 20px; }}
  .label {{ margin: 0 0 8px; font-weight: 700; font-size: 15px; }}
  .hero {{ width: 100%; height: auto; display: block; border-radius: 12px; background: #fff; }}
  .uses {{ display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 12px; }}
  figure {{ margin: 0; text-align: center; }}
  figcaption {{ font-size: 12px; color: #5b6b82; margin-top: 6px; }}
  .icon, .small, .dark {{ height: 84px; border-radius: 12px; display: flex; align-items: center; justify-content: center; gap: 10px; }}
  .icon {{ background: #eef1f5; }} .icon img {{ width: 64px; height: 64px; border-radius: 14px; }}
  .small {{ background: #eef1f5; }} .small img:first-child {{ width: 32px; border-radius: 7px; }} .small img:last-child {{ width: 20px; border-radius: 5px; }}
  .dark {{ background: #0b1426; }} .dark img {{ width: 44px; border-radius: 10px; }} .dark span {{ color: #fff; font-weight: 800; letter-spacing: 4px; font-size: 16px; }}
  .about {{ margin: 14px 0 0; font-size: 14px; line-height: 1.5; color: #334155; }}
  footer {{ max-width: 1180px; margin: 0 auto; padding: 0 24px 40px; color: #5b6b82; font-size: 13px; }}
</style>
</head>
<body>
<header>
  <h1>KIVU PLATINUM SOLUTIONS Ltd · choose a logo</h1>
  <p>Three new options, each keeping today's bold navy K and telling a different story with it. Each is shown large, as an app icon, small, and on a dark background.</p>
</header>
<main>
{chr(10).join(cards)}
</main>
<footer>Reply with the option you prefer (1, 2 or 3), or what to change. The chosen logo will then be made into the app icons, receipts and favicon.</footer>
</body>
</html>
'''
(OUT / 'choose-a-logo.html').write_text(html, encoding='utf-8')
print('written')

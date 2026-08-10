from pathlib import Path
from PIL import Image, ImageDraw


OUTPUT_DIR = Path(__file__).parent
SCALE = 4
CANVAS = 512 * SCALE
PINK = "#fb7299"
WHITE = "#ffffff"


def point(value):
    return round(value * SCALE)


def cubic(start, control_a, control_b, end, steps=48):
    points = []
    for index in range(steps + 1):
        t = index / steps
        inverse = 1 - t
        x = (
            inverse**3 * start[0]
            + 3 * inverse**2 * t * control_a[0]
            + 3 * inverse * t**2 * control_b[0]
            + t**3 * end[0]
        )
        y = (
            inverse**3 * start[1]
            + 3 * inverse**2 * t * control_a[1]
            + 3 * inverse * t**2 * control_b[1]
            + t**3 * end[1]
        )
        points.append((point(x), point(y)))
    return points


def render_master():
    image = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)

    draw.rounded_rectangle(
        (point(24), point(24), point(488), point(488)),
        radius=point(104),
        fill=PINK,
    )

    antenna_width = point(34)
    draw.line(
        [(point(190), point(151)), (point(148), point(109))],
        fill=WHITE,
        width=antenna_width,
    )
    draw.line(
        [(point(322), point(151)), (point(364), point(109))],
        fill=WHITE,
        width=antenna_width,
    )
    radius = antenna_width // 2
    for x, y in ((190, 151), (148, 109), (322, 151), (364, 109)):
        draw.ellipse(
            (point(x) - radius, point(y) - radius, point(x) + radius, point(y) + radius),
            fill=WHITE,
        )

    draw.rounded_rectangle(
        (point(94), point(157), point(418), point(403)),
        radius=point(62),
        outline=WHITE,
        width=point(34),
    )

    infinity_points = []
    infinity_points += cubic((256, 264), (224, 216), (154, 216), (154, 264))
    infinity_points += cubic((154, 264), (154, 312), (224, 312), (256, 264))[1:]
    infinity_points += cubic((256, 264), (288, 216), (358, 216), (358, 264))[1:]
    infinity_points += cubic((358, 264), (358, 312), (288, 312), (256, 264))[1:]
    sync_width = point(30)
    draw.line(infinity_points, fill=WHITE, width=sync_width, joint="curve")

    return image


master = render_master()
for size in (16, 32, 48, 128):
    icon = master.resize((size, size), Image.Resampling.LANCZOS)
    icon.save(OUTPUT_DIR / f"icon-{size}.png", optimize=True)

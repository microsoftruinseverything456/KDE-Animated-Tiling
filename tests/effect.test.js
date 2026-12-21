// The animations effect, run outside KWin against stubs of the handful of
// globals KWin gives a scripted effect.
import { assertEquals } from "./assert.js";

const src = Deno.readTextFileSync(new URL("../package/contents/code/main.js", import.meta.url));

const EFFECT = {
    Translation: 1, Size: 2, Opacity: 3, CrossFadePrevious: 4, Clip: 5,
    Left: 1 << 0, Top: 1 << 1, Right: 1 << 2, Bottom: 1 << 3,
};
const CURVES = { OutCubic: 6, OutQuad: 2, OutExpo: 14, OutBack: 21, Linear: 0 };

function signal() {
    const handlers = [];
    return { connect(fn) { handlers.push(fn); }, emit(...args) { handlers.forEach((fn) => fn(...args)); } };
}

function makeWindow(caption, geometry, extra = {}) {
    return {
        caption,
        geometry,
        expandedGeometry: geometry,
        visible: true, minimized: false, deleted: false,
        normalWindow: true, move: false, resize: false,
        windowFrameGeometryChanged: signal(),
        windowMaximizedStateAboutToChange: signal(),
        windowMaximizedStateChanged: signal(),
        windowFullScreenChanged: signal(),
        windowStartUserMovedResized: signal(),
        windowFinishUserMovedResized: signal(),
        ...extra,
    };
}

// Loads the effect with the given settings; returns it plus the animations it
// starts. `speed` stands in for Plasma's global animation speed: KWin's
// animationTime() scales every duration by it (0 is "Instant").
function load(config = {}, loaded = [], speed = 1) {
    const animations = [];
    const cancelled = [];
    const effect = {
        readConfig: (key, fallback) => (key in config ? config[key] : fallback),
        configChanged: signal(),
        animationEnded: signal(),
    };
    const effects = {
        windowAdded: signal(), windowClosed: signal(), stackingOrder: [],
        loaded: new Set(loaded),
        isEffectLoaded(name) { return this.loaded.has(name); },
    };
    let nextId = 1;
    const record = (spec) => { animations.push(spec); return nextId++; };
    const instance = new Function(
        "effect", "effects", "animate", "cancel", "animationTime", "print", "Effect", "QEasingCurve",
        src.replace('"use strict";', "") + "\nreturn new AnimatedTiling();",
    )(effect, effects, record, (id) => cancelled.push(id), (ms) => Math.round(ms * speed), () => {}, EFFECT, CURVES);
    return { fx: instance, animations, effect, effects, cancelled };
}

const types = (spec) => spec.animations.map((a) => a.type);
const faded = (list) => list.filter((spec) => types(spec).includes(EFFECT.CrossFadePrevious)).length;

// A re-tile: the window moves and changes size, so it is neither a divider
// nudge nor a single edge growing.
function retile(fx, window, from, to) {
    window.geometry = to;
    window.expandedGeometry = to;
    fx.onFrameGeometryChanged(window, from);
}

const LEFT = { x: 0, y: 0, width: 500, height: 900 };
const RIGHT = { x: 500, y: 0, width: 500, height: 900 };
const TOP = { x: 0, y: 0, width: 1000, height: 450 };

Deno.test("one window changing tile cross-fades its contents", () => {
    const { fx, animations } = load();
    retile(fx, makeWindow("A", LEFT), TOP, LEFT);
    assertEquals(animations.length, 1);
    assertEquals(types(animations[0]).sort(), [EFFECT.Translation, EFFECT.Size, EFFECT.CrossFadePrevious].sort());
});

Deno.test("a whole layout re-tiling only cross-fades the first couple of windows", () => {
    // Cross-fading makes KWin render each window into an offscreen buffer;
    // a burst of those in one frame is what brought a driver down.
    const { fx, animations } = load();
    const windows = ["A", "B", "C", "D"].map((c) => makeWindow(c, LEFT));
    for (const w of windows) retile(fx, w, TOP, RIGHT);
    assertEquals(animations.length, 4, "every window still animates");
    assertEquals(faded(animations), 2, "but only two of them cross-fade");
    assertEquals(animations.every((a) => types(a).includes(EFFECT.Size)), true, "all of them resize");
});

Deno.test("a later batch may cross-fade again", () => {
    const { fx, animations } = load();
    for (const w of [makeWindow("A", LEFT), makeWindow("B", LEFT)]) retile(fx, w, TOP, RIGHT);
    assertEquals(faded(animations), 2);
    fx.fadeBatchStarted = 0;                      // as if a moment had passed
    retile(fx, makeWindow("C", LEFT), TOP, LEFT);
    assertEquals(faded(animations), 3, "the next batch starts its own count");
});

Deno.test("a top edge growing upwards carries the contents with it", () => {
    // Meta+Up on a bottom-left quarter: the left half, grown upwards. The
    // contents already sit at the top, so they slide up with the edge rather
    // than the empty bottom of the window being uncovered first.
    const { fx, animations } = load();
    const bottomLeft = { x: 0, y: 540, width: 960, height: 540 };
    retile(fx, makeWindow("A", bottomLeft), bottomLeft, { x: 0, y: 0, width: 960, height: 1080 });
    assertEquals(animations.length, 1);
    assertEquals(types(animations[0]), [EFFECT.Clip, EFFECT.Translation]);
    const move = animations[0].animations[1];
    assertEquals([move.from, move.to], [{ value1: 0, value2: 540 }, { value1: 0, value2: 0 }]);
    assertEquals(animations[0].animations[0].curve, move.curve, "edge and contents keep pace");
});

Deno.test("a bottom edge growing downwards only uncovers", () => {
    const { fx, animations } = load();
    const topLeft = { x: 0, y: 0, width: 960, height: 540 };
    retile(fx, makeWindow("A", topLeft), topLeft, { x: 0, y: 0, width: 960, height: 1080 });
    assertEquals(types(animations[0]), [EFFECT.Clip], "the contents stay where they are");
});

// With fractional scaling (1.25 here: a 1536x914.4 work area), as KWin
// reported it for Meta+Up on a bottom-left quarter.
const FRACTIONAL_BOTTOM_LEFT = { x: 0, y: 457, width: 768, height: 456.79999999999995 };
const FRACTIONAL_LEFT = { x: 0, y: 0, width: 768, height: 914.4000000000001 };

Deno.test("with fractional scaling, a bottom corner going up still slides its edge", () => {
    // The bottom edge is at 913.8 before and 914.4 after: the same edge.
    const { fx, animations } = load();
    retile(fx, makeWindow("A", FRACTIONAL_BOTTOM_LEFT), FRACTIONAL_BOTTOM_LEFT, FRACTIONAL_LEFT);
    assertEquals(animations.length, 1);
    assertEquals(types(animations[0]), [EFFECT.Clip, EFFECT.Translation]);
});

Deno.test("rounding a moment later leaves the animation running", () => {
    // 15-25ms after the re-tile, KWin settles the height from 914.4000000000001
    // to 914.4. That must not cancel the animation or start another.
    const { fx, animations, cancelled } = load();
    const a = makeWindow("A", FRACTIONAL_BOTTOM_LEFT);
    retile(fx, a, FRACTIONAL_BOTTOM_LEFT, FRACTIONAL_LEFT);
    retile(fx, a, FRACTIONAL_LEFT, { x: 0, y: 0, width: 768, height: 914.4 });
    assertEquals(animations.length, 1, "no second animation");
    assertEquals(cancelled.length, 0, "the first one is not cancelled");
});

Deno.test("fractional rounding of the far edge keeps a divider resize symmetric", () => {
    const { fx, animations } = load();
    const before = { x: 0, y: 522.4, width: 945, height: 502 };
    const after = { ...before, y: 547, height: 477 };
    retile(fx, makeWindow("A", before), before, after);
    assertEquals(animations.map(types), [[EFFECT.Translation, EFFECT.Size]]);
});

Deno.test("a quarter tile widening to a half leaves the window beside it alone", () => {
    // Meta+Right on a top-left quarter: Plasma makes it the top half and
    // never touches the top-right window, which must not be clipped away.
    const { fx, animations, effects } = load();
    const quarter = { x: 0, y: 0, width: 500, height: 450 };
    const a = makeWindow("A", quarter);
    const b = makeWindow("B", { x: 500, y: 0, width: 500, height: 450 });
    effects.stackingOrder.push(a, b);
    retile(fx, a, quarter, { x: 0, y: 0, width: 1000, height: 450 });
    assertEquals(animations.map((spec) => spec.window.caption), ["A"], "only the widened window animates");
    assertEquals(types(animations[0]), [EFFECT.Clip]);
});

// ---- panels and split re-tiles ----------------------------------------------

const PANEL_OLD = { x: 0, y: 1018, width: 1920, height: 62 };
const PANEL_NEW = { x: 0, y: 984, width: 1920, height: 96 };

function panelChange(fx) {
    const panel = makeWindow("", PANEL_NEW, { dock: true, normalWindow: false });
    fx.onFrameGeometryChanged(panel, PANEL_OLD);
}

const durationOf = (spec) => spec.duration;

// Reconstruct both edges from the centre translation and size sent to KWin.
function displayedEdges(spec, axis = "x", t = 0) {
    const [move, size] = spec.animations;
    const { x, y, width, height } = spec.window.geometry;
    const target = axis === "x" ? x + width / 2 : y + height / 2;
    const key = axis === "x" ? "value1" : "value2";
    const interpolate = ({ from, to }) => to[key] + (from[key] - to[key]) * (1 - t) ** 3;
    const center = target + interpolate(move);
    const half = interpolate(size) / 2;
    return [center - half, center + half];
}

for (const axis of ["x", "y"]) {
    Deno.test(`divider moves on ${axis} preserve the gap and outside edges`, () => {
        const tile = (start, end) => axis === "x"
            ? { ...LEFT, x: start, width: end - start }
            : { ...TOP, y: start, height: end - start };
        const split = 610.4, gap = 18, end = 1536;
        for (const delta of [-46.4, 46.4]) {
            const { fx, animations } = load({}, [], 0.5);
            const first = tile(0, split);
            const second = tile(split + gap, end);
            retile(fx, makeWindow("A", first), first, tile(0, split + delta));
            retile(fx, makeWindow("B", second), second, tile(split + delta + gap, end));
            assertEquals(animations.map(durationOf), [100, 100]);
            for (const spec of animations) {
                assertEquals(types(spec), [EFFECT.Translation, EFFECT.Size]);
                assertEquals(spec.animations.map((a) => a.curve), [CURVES.OutCubic, CURVES.OutCubic]);
            }
            const [a, b] = animations;
            for (let frame = 0; frame <= 24; ++frame) {
                const t = frame / 24;
                const [start, near] = displayedEdges(a, axis, t);
                const [far, finish] = displayedEdges(b, axis, t);
                const expected = split + delta * (1 - (1 - t) ** 3);
                assertEquals(Math.abs(near - expected) < 1e-8, true, "divider position");
                assertEquals(Math.abs(far - near - gap) < 1e-8, true, "tile gap");
                assertEquals(Math.abs(start) + Math.abs(finish - end) < 1e-8, true, "outside edges");
            }
        }
    });
}

Deno.test("reversing a divider starts both tiles at their displayed edges", () => withClock((advance) => {
    const { fx, animations } = load();
    const a = makeWindow("A", LEFT);
    const b = makeWindow("B", RIGHT);
    const wider = { ...LEFT, width: 540 };
    const narrower = { ...RIGHT, x: 540, width: 460 };
    retile(fx, a, LEFT, wider);
    retile(fx, b, RIGHT, narrower);
    advance(animations[0].duration / 2);
    retile(fx, b, narrower, RIGHT);
    retile(fx, a, wider, LEFT);
    assertEquals(animations.length, 4);
    assertEquals(displayedEdges(animations[2]), [535, 1000]);
    assertEquals(displayedEdges(animations[3]), [0, 535]);
}));

Deno.test("swapping equal tiles remains a pure translation", () => {
    const { fx, animations } = load();
    retile(fx, makeWindow("A", LEFT), LEFT, RIGHT);
    retile(fx, makeWindow("B", RIGHT), RIGHT, LEFT);
    assertEquals(animations.map(types), [[EFFECT.Translation], [EFFECT.Translation]]);
    assertEquals(animations.map(durationOf), [200, 200]);
    assertEquals(animations.map((s) => s.animations[0].from.value1), [-500, 500]);
});

Deno.test("after a panel change, the windows glide together, quickly and without a fade", () => {
    const { fx, animations } = load({}, [], 15);
    panelChange(fx);
    // A only shrinks (top kept).
    retile(fx, makeWindow("A", LEFT), { x: 10, y: 10, width: 945, height: 1014 }, { x: 10, y: 10, width: 945, height: 980 });
    // C moves up and shrinks.
    retile(fx, makeWindow("C", LEFT), { x: 965, y: 522, width: 945, height: 502 }, { x: 965, y: 505, width: 945, height: 485 });
    assertEquals(animations.length, 2, "both animate");
    assertEquals(faded(animations), 0, "neither cross-fades");
    assertEquals(animations.every((a) => durationOf(a) < 200), true, "and both are short: " + animations.map(durationOf));
    assertEquals(types(animations[0]).sort(), [EFFECT.Translation, EFFECT.Size].sort());
});

Deno.test("a re-tile that arrives in two parts animates from where the window was", () => withClock(() => {
    // KWin first moves the window at its old size, then the re-tile lands.
    const { fx, animations } = load();
    const c = makeWindow("C", LEFT);
    const was = { x: 965, y: 522, width: 945, height: 502 };
    const between = { x: 965, y: 498, width: 945, height: 502 };
    const final = { x: 965, y: 505, width: 945, height: 485 };
    retile(fx, c, was, between);
    retile(fx, c, between, final);
    const last = animations[animations.length - 1];
    const size = last.animations.find((a) => a.type === EFFECT.Size);
    assertEquals([size.from.value1, size.from.value2], [945, 502], "from the old size");
    const move = last.animations.find((a) => a.type === EFFECT.Translation);
    // Centre to centre: old centre y 773, new centre y 747.5.
    assertEquals(move.from.value2, 25.5, "and from the old place, not the in-between one");
}));

Deno.test("a staged resize continues from the displayed move despite rounding", () => withClock((advance) => {
    const { fx, animations, cancelled } = load();
    const a = makeWindow("A", LEFT);
    const rounded = { ...RIGHT, x: 500.4 };
    retile(fx, a, LEFT, RIGHT);
    advance(20);
    retile(fx, a, RIGHT, rounded);
    assertEquals(cancelled, [], "rounding alone keeps the move running");
    advance(80);
    retile(fx, a, rounded, TOP);
    assertEquals(cancelled, [1]);
    assertEquals(animations.map(types), [[EFFECT.Translation], [EFFECT.Translation, EFFECT.Size]]);
    assertEquals(displayedEdges(animations[1]), [437.5, 937.5]);
}));

Deno.test("a completed move is not replayed by a second geometry update", () => withClock((advance) => {
    const { fx, animations, effect } = load({}, [], 0.5);
    const a = makeWindow("A", LEFT);
    retile(fx, a, LEFT, RIGHT);
    advance(animations[0].duration + 10);
    effect.animationEnded.emit(a, a.hkAnimation);
    retile(fx, a, RIGHT, TOP);
    assertEquals(displayedEdges(animations[1]), [500, 1000]);
}));

// Runs `fn` with the clock stopped at 1000ms; `fn` is given a way to move it on.
function withClock(fn) {
    const real = Date.now;
    let now = 1000;
    Date.now = () => now;
    try {
        fn((ms) => { now += ms; });
    } finally {
        Date.now = real;
    }
}

Deno.test("a half moved across and quickly back animates back from where it is", () => {
    // Meta+Right on the left half, then Meta+Left half way through.
    withClock((advance) => {
        const { fx, animations, cancelled } = load();
        const a = makeWindow("A", LEFT);
        retile(fx, a, LEFT, RIGHT);
        advance(100);                               // half of 200ms: 87.5% there (ease out cubic)
        retile(fx, a, RIGHT, LEFT);
        assertEquals(animations.length, 2, "the way back animates too");
        assertEquals(cancelled, [1], "the original move is cancelled exactly once");
        const back = animations[1].animations.find((x) => x.type === EFFECT.Translation);
        assertEquals(back.from.value1, 437.5, "from where it was drawn, 437.5px across");
    });
});

Deno.test("a new target at the displayed position stops the previous move", () => withClock((advance) => {
    const { fx, animations, cancelled } = load();
    const a = makeWindow("A", LEFT);
    retile(fx, a, LEFT, RIGHT);
    advance(100); // Halfway through OutCubic, the left edge is at 437.5.
    retile(fx, a, RIGHT, { ...LEFT, x: 437.9 });
    assertEquals(cancelled, [1]);
    assertEquals(animations.length, 1, "no replacement for a sub-pixel difference");
}));

Deno.test("interrupting an edge slide moves on from where the window is drawn", () => {
    // Top-right corner, Meta+Left (the top half: the left edge slides out),
    // then Meta+Right part way through (back to the corner).
    withClock((advance) => {
        const { fx, animations } = load();
        const corner = { x: 500, y: 0, width: 500, height: 450 };
        const a = makeWindow("A", corner);
        retile(fx, a, corner, TOP);
        assertEquals(types(animations[0]), [EFFECT.Clip, EFFECT.Translation]);
        advance(90);                                // half of 180ms
        retile(fx, a, TOP, corner);
        assertEquals(animations.length, 2);
        assertEquals(types(animations[1]).includes(EFFECT.Clip), false, "no slide: a plain move and resize");
        const size = animations[1].animations.find((x) => x.type === EFFECT.Size);
        assertEquals(size.from.value1, 937.5, "from the width it had reached");
    });
});

Deno.test("a resize that interrupts an animation does not cross-fade", () => {
    // Meta+Down twice, quickly: the top-left quarter grows to the left half,
    // and before that has finished it shrinks to the bottom-left quarter.
    // A cross-fade started then would have no earlier picture to fade from.
    const { fx, animations } = load();
    const a = makeWindow("A", TOP);
    const topLeft = { x: 0, y: 0, width: 960, height: 540 };
    const left = { x: 0, y: 0, width: 960, height: 1080 };
    retile(fx, a, topLeft, left);
    retile(fx, a, left, { x: 0, y: 540, width: 960, height: 540 });
    assertEquals(animations.length, 2, "both still animate");
    assertEquals(faded(animations), 0);
});

Deno.test("once an animation has finished, the next resize cross-fades again", () => {
    const { fx, animations, effect } = load();
    const a = makeWindow("A", TOP);
    retile(fx, a, LEFT, TOP);
    a.hkVisual.end = Date.now() - 1;             // the first one has finished
    effect.animationEnded.emit(a, a.hkAnimation);
    fx.fadeBatchStarted = 0;                     // and its batch is long gone
    retile(fx, a, TOP, RIGHT);
    assertEquals(faded(animations), 2);
});

Deno.test("a completion without a usable ID releases the cross-fade guard", () => withClock((advance) => {
    const { fx, animations, effect } = load();
    const a = makeWindow("A", LEFT);
    retile(fx, a, LEFT, TOP);
    advance(animations[0].duration + 15);
    effect.animationEnded.emit(a, 0);
    retile(fx, a, TOP, RIGHT);
    assertEquals(faded(animations), 2);
}));

Deno.test("a late completion cannot clear a replacement animation", () => withClock((advance) => {
    const { fx, animations, effect } = load();
    const a = makeWindow("A", LEFT);
    retile(fx, a, LEFT, RIGHT);
    advance(100);
    retile(fx, a, RIGHT, LEFT);
    advance(100);
    effect.animationEnded.emit(a, 0);
    retile(fx, a, LEFT, TOP);
    assertEquals(faded(animations), 0);
    assertEquals(displayedEdges(animations[2]), [54.6875, 554.6875]);
}));

Deno.test("a resize in an animation's last frames, before KWin ends it, does not cross-fade", () => {
    // KWin starts an animation on the next frame, so it ends a little after
    // our clock says: a cross-fade started then makes the window flash.
    const { fx, animations } = load();
    const a = makeWindow("A", TOP);
    retile(fx, a, LEFT, TOP);
    a.hkVisual.end = Date.now() - 1;             // done by our clock, not yet by KWin's
    fx.fadeBatchStarted = 0;
    retile(fx, a, TOP, RIGHT);
    assertEquals(animations.length, 2);
    assertEquals(faded(animations), 1, "only the first");
});

Deno.test("if KWin never says an animation ended, cross-fading comes back soon after", () => {
    const { fx, animations } = load();
    const a = makeWindow("A", TOP);
    retile(fx, a, LEFT, TOP);
    a.hkVisual.end = Date.now() - 1000;
    fx.fadeBatchStarted = 0;
    retile(fx, a, TOP, RIGHT);
    assertEquals(faded(animations), 2);
});

Deno.test("Plasma's global animation speed sets every duration", () => {
    const { fx, animations } = load({}, [], 2);
    retile(fx, makeWindow("A", TOP), LEFT, TOP);
    const quarter = { x: 0, y: 0, width: 500, height: 450 };
    retile(fx, makeWindow("B", quarter), quarter, { x: 0, y: 0, width: 1000, height: 450 });
    assertEquals(animations.map(durationOf), [400, 360], "a move and an edge slide, both twice as long");
});

Deno.test("with Plasma's animation speed at Instant, nothing animates", () => {
    const { fx, animations } = load({}, [], 0);
    retile(fx, makeWindow("A", TOP), LEFT, TOP);
    const quarter = { x: 0, y: 0, width: 500, height: 450 };
    retile(fx, makeWindow("B", quarter), quarter, { x: 0, y: 0, width: 1000, height: 450 });
    assertEquals(animations.length, 0);
});

// Plasma's Maximize effect on, as KWin reports a maximized window being
// tiled with Meta+Down under fractional scaling.
const MAXIMIZED = { x: 0, y: 0, width: 1536, height: 914.4 };
const BOTTOM_HALF = { x: 0, y: 457, width: 1536, height: 456.79999999999995 };
const BOTTOM_HALF_ROUNDED = { x: 0, y: 457, width: 1536, height: 456.8 };

function maximizedThenTiled(fx, a) {
    fx.manage(a);
    a.windowMaximizedStateAboutToChange.emit(a);
    a.windowMaximizedStateChanged.emit(a);
    retile(fx, a, MAXIMIZED, BOTTOM_HALF);
}

Deno.test("with Plasma's Maximize effect on, maximizing is left to it", () => {
    const { fx, animations } = load({}, ["maximize"]);
    maximizedThenTiled(fx, makeWindow("A", MAXIMIZED));
    assertEquals(animations.length, 0);
});

Deno.test("when rounding cuts Plasma's Maximize effect short, this takes over from the start", () => {
    const { fx, animations } = load({}, ["maximize"]);
    const a = makeWindow("A", MAXIMIZED);
    maximizedThenTiled(fx, a);
    retile(fx, a, BOTTOM_HALF, BOTTOM_HALF_ROUNDED);
    assertEquals(animations.length, 1);
    const size = animations[0].animations.find((x) => x.type === EFFECT.Size);
    assertEquals([size.from.value1, size.from.value2], [1536, 914.4], "from the maximized size");
    assertEquals(faded(animations), 0, "no fade: the Maximize effect's was cut short");
});

Deno.test("a quick second press while Plasma's Maximize effect runs is animated", () => {
    const { fx, animations } = load({}, ["maximize"]);
    const a = makeWindow("A", MAXIMIZED);
    maximizedThenTiled(fx, a);
    retile(fx, a, BOTTOM_HALF, { x: 0, y: 0, width: 768, height: 914.4 });   // Meta+Left straight after
    assertEquals(animations.length, 1);
    const size = animations[0].animations.find((x) => x.type === EFFECT.Size);
    assertEquals([size.from.value1, size.from.value2], [1536, 456.79999999999995], "from the half it had reached");
    assertEquals(faded(animations), 0);
});

Deno.test("a quick move at the same size while Plasma's Maximize effect runs is animated", () => {
    // Maximized, Meta+Left, then Meta+Right straight away: the Maximize
    // effect is still shrinking the window, and does not follow the move.
    const { fx, animations } = load({}, ["maximize"]);
    const a = makeWindow("A", MAXIMIZED);
    fx.manage(a);
    a.windowMaximizedStateAboutToChange.emit(a);
    a.windowMaximizedStateChanged.emit(a);
    const left = { x: 0, y: 0, width: 768, height: 914.4 };
    retile(fx, a, MAXIMIZED, left);
    assertEquals(animations.length, 0, "the restore is the Maximize effect's");
    retile(fx, a, left, { x: 768, y: 0, width: 768, height: 914.4 });
    assertEquals(animations.length, 1, "the move is ours");
    assertEquals(types(animations[0]), [EFFECT.Translation]);
});

Deno.test("a move before the maximize itself is left to Plasma's Maximize effect", () => {
    const { fx, animations } = load({}, ["maximize"]);
    const a = makeWindow("A", LEFT);
    fx.manage(a);
    a.windowMaximizedStateAboutToChange.emit(a);
    retile(fx, a, LEFT, RIGHT);
    assertEquals(animations.length, 0);
});

Deno.test("once Plasma's Maximize effect has finished, the next re-tile is ours again", () => {
    const { fx, animations } = load({}, ["maximize"]);
    const a = makeWindow("A", MAXIMIZED);
    maximizedThenTiled(fx, a);
    a.hkMaximize.until = Date.now() - 1;            // its animation is over
    retile(fx, a, BOTTOM_HALF, { x: 0, y: 0, width: 768, height: 914.4 });
    assertEquals(animations.length, 1);
});

Deno.test("with Plasma's Maximize effect off, a maximized window tiling animates", () => {
    // Maximized, then Meta+Down: the window leaves the maximized state.
    const { fx, animations } = load();
    const a = makeWindow("A", LEFT);
    fx.manage(a);
    a.windowMaximizedStateAboutToChange.emit(a);
    retile(fx, a, { x: 0, y: 0, width: 1536, height: 914.4 }, { x: 0, y: 457, width: 1536, height: 456.79999999999995 });
    assertEquals(animations.length, 1);
});

Deno.test("with Plasma's Maximize effect off, a window partly off screen animates to maximized", () => {
    const { fx, animations } = load();
    const a = makeWindow("A", LEFT);
    fx.manage(a);
    a.windowMaximizedStateAboutToChange.emit(a);
    retile(fx, a, { x: -400, y: 300, width: 900, height: 600 }, { x: 0, y: 0, width: 1536, height: 914.4 });
    assertEquals(animations.length, 1);
    assertEquals(types(animations[0]).includes(EFFECT.Translation), true);
});

Deno.test("fullscreen transitions remain KWin's responsibility", () => {
    const { fx, animations } = load();
    const a = makeWindow("A", LEFT);
    fx.manage(a);
    a.windowFullScreenChanged.emit(a);
    retile(fx, a, LEFT, MAXIMIZED);
    assertEquals(animations.length, 0);
});

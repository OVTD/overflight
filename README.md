# Overflight

![The plane banking through the canyon with three red craft ahead](preview.jpg)

A flight shooter in the browser. You fly a small plane through five voxel places, dodge what is fired at you, pick up weapons and fight one large craft in each place.

Every frame is ray traced in WebGL 2: shadows, reflections, water and the light that bounces between walls. There are no libraries and no build step.

## Controls

The guns fire on their own when an enemy is in front of you.

The autopilot plays the game for you. Start with it from the first screen, or switch it on in flight. Steer to take over. Flights it had a hand in do not count towards your best score.

|  | Keyboard | Touch |
| --- | --- | --- |
| Steer | `W` `A` `S` `D` or arrows | Drag |
| Speed | `E` faster, `Q` slower | Slide the right edge |
| Roll through shots | `R` | Double tap |
| Pulse, once charged | `Space` | Tap Pulse |
| Autopilot | `T` | In the pause menu |
| Pause | `Esc` or `P` | Pause button |
| Sound | `M` | In the pause menu |
| Full screen | `F` |  |

`W` or up dives and `S` or down climbs, like pushing and pulling a stick. The pause menu can switch that.

In the menus, the arrows choose and `Enter` starts.

## Run it on your computer

Browsers will not load the game straight from a file, so serve the folder:

```
python3 -m http.server
```

Then open http://localhost:8000.

## Put it on GitHub Pages

1. Commit these files to the top level of your repository.
2. Open Settings, then Pages. Choose "Deploy from a branch", then `main` and `/ (root)`.
3. In `index.html`, change `YOUR-NAME` and the repository name in the `og:image` address, so shared links show the picture.

## What it needs

A current Chrome, Edge, Safari or Firefox and a graphics chip with WebGL 2. The game lowers its own detail to stay smooth. You can also set it in the pause menu.

## Files

| File | What it does |
| --- | --- |
| `index.html` | The page, menus and flight display |
| `js/main.js` | Start-up, controls, menus and picture quality |
| `js/game.js` | Flight, enemies, weapons, autopilot and camera |
| `js/physics.js` | Debris, collisions, fire and smoke |
| `js/render.js`, `js/shaders.js` | The ray tracer |
| `js/world.js`, `js/gen.js`, `js/worker.js` | Terrain, built in the background as you fly |
| `js/models.js`, `js/palette.js`, `js/env.js` | Craft, colours, and the light in each place |
| `js/audio.js` | Sound, made in the browser |

The typeface is [B612](https://github.com/polarsys/b612), under the SIL Open Font License (`fonts/OFL.txt`).

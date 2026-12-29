# Ayvon

A notch at the top of the screen that keeps small everyday things within reach.
An *ayvon* is the open veranda of an Uzbek house, where everything you need is close by.

![Ayvon showing the music page](screenshot.png)

**Collapsed**, it shows one thing at a time: the current song, a running timer, an event
that starts within an hour, or the weather and system status.

**Open** (hover over it, click it, or press `Ctrl`+`Alt`+`N`), it has six pages:

- Music: controls for any MPRIS player
- Shelf: drag files in, open or copy them, turn images into a PDF
- Focus timer
- Weather and air quality
- Calendar events
- System status

The clock moves to the left side of the top bar to make room for the notch. It returns to
its place when the extension is disabled or removed, and can be kept in the centre in the
settings.

## Privacy

- **Weather**: the coordinates of the chosen city, rounded to about 1 km, are sent to
  [Open-Meteo](https://open-meteo.com) (CC BY 4.0). Weather can be turned off.
- **Cover art** is downloaded from the address given by the media player and kept in
  `~/.cache/ayvon` for a month.
- **Clipboard**: files are copied only when you press the Copy button. It is never read.
- The shelf remembers where files are. It never moves or changes them.

## Installing

Requires GNOME Shell 46 (Ubuntu 24.04) or 50 (Ubuntu 26.04).

1. Download the `.zip` file from the
   [latest release](https://github.com/SanjarbekSaminjonov/ayvon/releases/latest).
2. Install it:

   ```sh
   gnome-extensions install --force ayvon@sanjarbeksaminjonov.github.io.shell-extension.zip
   ```

3. Log out and back in, then turn it on:

   ```sh
   gnome-extensions enable ayvon@sanjarbeksaminjonov.github.io
   ```

To build the `.zip` yourself, run `python3 build.py`; it ends up in `dist/`.

## Releasing

Raise `version-name` in `metadata.json`, commit it, then push a matching tag:

```sh
git tag -a v1.2.0 -m "Ayvon 1.2.0"
git push origin main v1.2.0
```

GitHub Actions builds the `.zip` and publishes the release.

## Translations

Copy `po/ayvon.pot` to `po/<language>.po`, translate it and run `build.py`.

## About the code

AI tools were used in the development of this extension.

## Licence

MIT, see [LICENSE](LICENSE).

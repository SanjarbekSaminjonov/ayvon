# Ayvon

A notch at the top of the screen that keeps small everyday things within reach.
An *ayvon* is the open veranda of an Uzbek house, where everything you need is close by.

![Ayvon showing the music page](screenshot.png)

**Collapsed**, it shows one thing at a time: the current song, a running timer, an event
that starts within an hour, or the weather and system status.

**Open** (hover over it, click it, or press `Ctrl`+`Alt`+`N`), it has seven pages:

- Music: controls for any MPRIS player
- Shelf: drag files in, open or copy them, turn images into a PDF
- Clipboard: the text, links, colours, images and files you copied lately, with search.
  It is off until you turn it on. `Super`+`C` opens it, `Enter` copies the first match
- Focus timer
- Weather and air quality for one or two cities you choose, in °C or °F
- Calendar events
- System status: processor, graphics cards, memory, battery, disk, network and
  the batteries of connected devices such as headphones and mice

When headphones, a phone or the like connect, their name and battery are shown for a moment.

The clock moves to the left side of the top bar to make room for the notch. It returns to
its place when the extension is disabled or removed, and can be kept in the centre in the
settings.

## Privacy

- **Weather**: the coordinates of the chosen cities, rounded to about 1 km, are sent to
  [Open-Meteo](https://open-meteo.com) (CC BY 4.0), and so is what you type when searching
  for a city. Weather can be turned off.
- **Updates**: once a day Ayvon asks GitHub for the latest release. This can be turned off.
- **Cover art** is downloaded from the address given by the media player and kept in
  `~/.cache/ayvon` for a month.
- **Clipboard**: it is read only after you turn the clipboard history on. What you copy is
  then kept in memory until you log out or turn the history off, the last 40 items at most.
  It is never written to disk or sent anywhere. What password managers mark as secret is left
  out, but a password copied from elsewhere looks like any other text: remove it by hand.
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

GNOME Shell only looks for new extensions when you log in. To skip logging out in step 3,
press `Alt`+`F2`, type `lg`, press `Enter`, then paste this line into the console that opens
and press `Enter`. `Esc` closes the console.

```js
const id = 'ayvon@sanjarbeksaminjonov.github.io', dir = Gio.File.new_for_path(`${global.userdatadir}/extensions/${id}`), manager = Main.extensionManager; manager.loadExtension(manager.createExtensionObject(id, dir, 2)); manager.enableExtension(id)
```

To build the `.zip` yourself, run `python3 build.py`; it ends up in `dist/`.

## Updating

To see which version is installed:

```sh
grep version-name ~/.local/share/gnome-shell/extensions/ayvon@sanjarbeksaminjonov.github.io/metadata.json
```

After an update without logging out, GNOME Shell itself (`gnome-extensions info`, Extension
Manager) shows the old number until you next log in, but the new version is running.

### Automatically (1.2.0 and later)

Nothing to do: once a day Ayvon looks for a new release on GitHub, installs it and starts it
right away, without logging out. It first checks that the release supports your GNOME Shell
and that the download has the checksum published with it.

To update right away, press *Update now* in the settings (1.4.0 and later). This also works
when automatic updates are turned off.

### By hand (1.2.0 and later)

Download the new `.zip`, then install it and turn the extension off and on. Without the
pause in between, GNOME Shell sometimes leaves it off.

```sh
gnome-extensions install --force ayvon@sanjarbeksaminjonov.github.io.shell-extension.zip
gnome-extensions disable ayvon@sanjarbeksaminjonov.github.io
sleep 1
gnome-extensions enable ayvon@sanjarbeksaminjonov.github.io
```

### From 1.0.0 or 1.1.0

These versions cannot update themselves, and GNOME Shell keeps their code in memory until you
log out, even if you remove the extension first. Install the new `.zip`:

```sh
gnome-extensions install --force ayvon@sanjarbeksaminjonov.github.io.shell-extension.zip
```

Then do one of these, only this once:

- **Log out and back in.** This always works.
- **On X11**, press `Alt`+`F2`, type `r` and press `Enter`. GNOME Shell restarts and your
  windows stay open. `echo $XDG_SESSION_TYPE` tells whether you are on X11 or Wayland.
- **On Wayland, without logging out**, copy the loader under a new name:

  ```sh
  cd ~/.local/share/gnome-shell/extensions/ayvon@sanjarbeksaminjonov.github.io && cp extension.js loader.js
  ```

  Then press `Alt`+`F2`, type `lg`, press `Enter`, paste this line into the console that
  opens and press `Enter`. `Esc` closes the console.

  ```js
  const ext = Main.extensionManager.lookup('ayvon@sanjarbeksaminjonov.github.io'), {default: Ayvon} = await import(`${ext.dir.get_uri()}/loader.js`); ext.stateObj.disable(); ext.stateObj = new Ayvon({...ext.metadata, dir: ext.dir, path: ext.path}); ext.stateObj.restart()
  ```

## Releasing

Raise `version-name` in `metadata.json`, commit it, then push a matching tag:

```sh
git tag -a v1.7.0 -m "Ayvon 1.7.0"
git push origin main v1.7.0
```

GitHub Actions builds the `.zip` and publishes the release. Everyone with automatic updates
gets it within a day, so test the build first.

## Translations

Copy `po/ayvon.pot` to `po/<language>.po`, translate it and run `build.py`.

## About the code

AI tools were used in the development of this extension.

## Licence

MIT, see [LICENSE](LICENSE).
